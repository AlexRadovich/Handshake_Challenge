"""
Plain-English Quant backend.

Run locally:
1. python3 -m venv .venv
2. source .venv/bin/activate
3. pip install -r requirements.txt
4. export OPENAI_API_KEY="your_api_key_here"
5. export OPENAI_MODEL="gpt-5.4-mini"  # optional, defaults to a lower-cost model
6. uvicorn main:app --reload --port 8000

The frontend in `frontend/app/page.tsx` expects this API at:
http://127.0.0.1:8000
"""

from __future__ import annotations

import ast
import json
import math
import os
import re
import uuid
from datetime import date, datetime, timedelta
from typing import Any, Literal

import pandas as pd
import yfinance as yf
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from openai import OpenAI
from pydantic import BaseModel, Field


class BacktestOptions(BaseModel):
    symbol: str | None = None
    start_date: date | None = None
    end_date: date | None = None
    initial_cash: float | None = Field(default=None, gt=0)


class BacktestRequest(BaseModel):
    prompt: str = Field(..., min_length=5, description="Plain-English strategy prompt.")
    options: BacktestOptions | None = None


class NormalizedSpec(BaseModel):
    ticker: str
    start_date: date
    end_date: date
    initial_cash: float
    dip_threshold_pct: float
    dip_lookback_days: int
    assumptions: list[str]


class GeneratedStrategy(BaseModel):
    summary: str
    assumptions: list[str]
    warnings: list[str]
    code: str


class SuccessResponse(BaseModel):
    ok: Literal[True] = True
    request_id: str
    strategy_summary: str
    normalized_spec: dict[str, Any]
    generated_code: str
    results: dict[str, Any]
    warnings: list[str]


class ErrorResponse(BaseModel):
    ok: Literal[False] = False
    request_id: str
    stage: Literal["validation", "data", "generation", "execution", "result-validation"]
    error_code: str
    message: str
    details: dict[str, Any] = Field(default_factory=dict)


app = FastAPI(title="Plain-English Quant API", version="0.1.0")

allowed_origins = os.getenv(
    "FRONTEND_ORIGINS",
    "http://localhost:3000,http://127.0.0.1:3000",
).split(",")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in allowed_origins if origin.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


OPENAI_MODEL = os.getenv("OPENAI_MODEL", "gpt-5.4-mini")
TRADING_DAYS_PER_YEAR = 252
ROUND_TRIP_COST = 0.001
DEFAULT_INITIAL_CASH = 10_000.0
DEFAULT_DIP_THRESHOLD = 0.03
DEFAULT_DIP_LOOKBACK = 20

COMPANY_TO_TICKER = {
    "apple": "AAPL",
    "amazon": "AMZN",
    "alphabet": "GOOGL",
    "google": "GOOGL",
    "meta": "META",
    "facebook": "META",
    "microsoft": "MSFT",
    "nvidia": "NVDA",
    "tesla": "TSLA",
    "netflix": "NFLX",
    "spy": "SPY",
    "s&p 500": "SPY",
    "s and p 500": "SPY",
    "bitcoin": "BTC-USD",
    "btc": "BTC-USD",
    "ethereum": "ETH-USD",
    "eth": "ETH-USD",
}

BANNED_IDENTIFIERS = {
    "__import__",
    "compile",
    "eval",
    "exec",
    "getattr",
    "globals",
    "locals",
    "open",
    "os",
    "pathlib",
    "setattr",
    "socket",
    "subprocess",
    "sys",
}

BANNED_NODES = (
    ast.Import,
    ast.ImportFrom,
    ast.FunctionDef,
    ast.AsyncFunctionDef,
    ast.ClassDef,
    ast.With,
    ast.AsyncWith,
    ast.For,
    ast.AsyncFor,
    ast.While,
    ast.Try,
    ast.Raise,
    ast.Delete,
    ast.Lambda,
    ast.Global,
    ast.Nonlocal,
)


class SafePandasProxy:
    Series = pd.Series


def make_error(
    request_id: str,
    stage: ErrorResponse.model_fields["stage"].annotation,
    error_code: str,
    message: str,
    *,
    status_code: int,
    details: dict[str, Any] | None = None,
) -> JSONResponse:
    payload = ErrorResponse(
        request_id=request_id,
        stage=stage,
        error_code=error_code,
        message=message,
        details=details or {},
    )
    return JSONResponse(status_code=status_code, content=payload.model_dump(mode="json"))


def most_recent_trading_day(reference: date) -> date:
    current = reference
    while current.weekday() >= 5:
        current -= timedelta(days=1)
    return current


def extract_ticker(prompt: str, requested_symbol: str | None) -> tuple[str, bool]:
    if requested_symbol:
        return requested_symbol.upper(), False

    lower_prompt = prompt.lower()
    for company_name, ticker in COMPANY_TO_TICKER.items():
        if company_name in lower_prompt:
            return ticker, False

    ticker_candidates = re.findall(r"\b[A-Z]{1,5}(?:-[A-Z]{3})?\b", prompt)
    ignored = {"I", "A", "PM", "GDP", "USD"}
    for candidate in ticker_candidates:
        if candidate not in ignored:
            return candidate, False

    return "SPY", True


def build_smart_defaults(request: BacktestRequest) -> tuple[NormalizedSpec, list[str]]:
    warnings: list[str] = []
    ticker, used_default_symbol = extract_ticker(
        request.prompt,
        request.options.symbol if request.options else None,
    )
    if used_default_symbol:
        warnings.append("No ticker was detected, so the backend defaulted to SPY.")

    today = most_recent_trading_day(date.today() - timedelta(days=1))
    start_date = request.options.start_date if request.options and request.options.start_date else today - timedelta(days=365 * 5)
    end_date = request.options.end_date if request.options and request.options.end_date else today
    initial_cash = request.options.initial_cash if request.options and request.options.initial_cash else DEFAULT_INITIAL_CASH

    if start_date >= end_date:
        raise ValueError("start_date must be earlier than end_date.")

    lower_prompt = request.prompt.lower()
    assumptions = [
        "Single-asset strategy.",
        "Daily bars with signals applied one trading day later to avoid lookahead bias.",
        "Auto-adjusted Yahoo Finance data.",
        "0.10% round-trip trading cost on position changes.",
    ]

    if "dip" in lower_prompt:
        assumptions.append(
            "Interpreted 'dip' as the close being at least 3% below the 20-day rolling high."
        )

    if not any(keyword in lower_prompt for keyword in ("buy", "long", "hold", "dip", "cross", "average", "momentum", "mean reversion")):
        warnings.append("The prompt was vague, so the strategy generator will fall back to a simple buy-and-hold style interpretation.")

    spec = NormalizedSpec(
        ticker=ticker,
        start_date=start_date,
        end_date=end_date,
        initial_cash=float(initial_cash),
        dip_threshold_pct=DEFAULT_DIP_THRESHOLD,
        dip_lookback_days=DEFAULT_DIP_LOOKBACK,
        assumptions=assumptions,
    )
    return spec, warnings


def fetch_price_history(spec: NormalizedSpec) -> pd.DataFrame:
    end_exclusive = spec.end_date + timedelta(days=1)
    df = yf.download(
        spec.ticker,
        start=spec.start_date.isoformat(),
        end=end_exclusive.isoformat(),
        auto_adjust=True,
        progress=False,
    )
    if df.empty:
        raise ValueError(f"No price history was returned for {spec.ticker}.")

    if isinstance(df.columns, pd.MultiIndex):
        df.columns = df.columns.get_level_values(0)

    df = df.rename(columns={column: str(column).lower().replace(" ", "_") for column in df.columns})
    for required in ("open", "high", "low", "close"):
        if required not in df.columns:
            raise ValueError(f"Missing required column '{required}' in downloaded data.")

    if "volume" not in df.columns:
        df["volume"] = 0.0

    df = df[["open", "high", "low", "close", "volume"]].dropna().copy()
    df.index = pd.to_datetime(df.index).tz_localize(None)
    if len(df) < 40:
        raise ValueError("Not enough daily bars were returned to run a meaningful backtest.")
    return df


def strategy_output_schema() -> dict[str, Any]:
    return {
        "type": "object",
        "properties": {
            "summary": {"type": "string"},
            "assumptions": {
                "type": "array",
                "items": {"type": "string"},
            },
            "warnings": {
                "type": "array",
                "items": {"type": "string"},
            },
            "code": {"type": "string"},
        },
        "required": ["summary", "assumptions", "warnings", "code"],
        "additionalProperties": False,
    }


def generate_strategy_code(prompt: str, spec: NormalizedSpec) -> GeneratedStrategy:
    client = OpenAI()
    system_message = """
You translate a plain-English trading idea into a small pandas code snippet.

You are writing code for a constrained execution environment.
Rules:
- Output JSON that matches the provided schema.
- The Python code must be plain statements only, with no markdown fences.
- No imports, no functions, no classes, no loops, no try/except.
- Use only `df`, `pd`, and scalar literals.
- `df` is a pandas DataFrame with lowercase columns: open, high, low, close, volume.
- The code must assign a pandas Series named `signal`.
- `signal` must use values between -1.0 and 1.0, where -1.0 is fully short, 0.0 is cash, and 1.0 is fully long.
- Do not calculate returns, equity, Sharpe, CAGR, or drawdown.
- If the user is vague, return a simple buy-and-hold signal.
- If the user says 'dip' without defining it, use the supplied smart defaults.
""".strip()

    user_message = json.dumps(
        {
            "prompt": prompt,
            "normalized_spec": spec.model_dump(mode="json"),
        },
        indent=2,
    )

    response = client.responses.create(
        model=OPENAI_MODEL,
        input=[
            {"role": "system", "content": system_message},
            {"role": "user", "content": user_message},
        ],
        text={
            "format": {
                "type": "json_schema",
                "name": "strategy_code",
                "strict": True,
                "schema": strategy_output_schema(),
            }
        },
    )
    payload = json.loads(response.output_text)
    return GeneratedStrategy(**payload)


def fallback_strategy_code(prompt: str, spec: NormalizedSpec) -> GeneratedStrategy:
    lower_prompt = prompt.lower()
    short_bias = any(keyword in lower_prompt for keyword in ("sell", "short", "bet against"))
    warnings = ["OpenAI generation was unavailable, so the backend used a rule-based fallback."]

    if "dip" in lower_prompt:
        if short_bias:
            code = f"""
signal = pd.Series(0.0, index=df.index)
rolling_low = df["close"].rolling({spec.dip_lookback_days}).min()
rally_from_low = (df["close"] / rolling_low) - 1.0
signal = (rally_from_low >= {spec.dip_threshold_pct}).astype(float).mul(-1.0).fillna(0.0)
""".strip()
            summary = "Short the asset when it rises at least 3% above its 20-day rolling low."
            assumptions = [
                "Fallback interpreted a sell/rise setup as a short exposure rule.",
            ]
        else:
            code = f"""
signal = pd.Series(0.0, index=df.index)
rolling_high = df["close"].rolling({spec.dip_lookback_days}).max()
drawdown_from_high = (df["close"] / rolling_high) - 1.0
signal = (drawdown_from_high <= -{spec.dip_threshold_pct}).astype(float).fillna(0.0)
""".strip()
            summary = "Buy the asset when it is at least 3% below its 20-day rolling high."
            assumptions = [
                "Fallback interpreted 'dip' using the documented smart default.",
            ]
    else:
        short_window, long_window = 20, 50
        windows = [int(value) for value in re.findall(r"(\d+)[-\s]?day", lower_prompt)]
        if len(windows) >= 2:
            short_window, long_window = sorted(windows[:2])

        if "average" in lower_prompt or "cross" in lower_prompt or "momentum" in lower_prompt:
            multiplier = "-1.0 * " if short_bias else ""
            stance_label = "Short" if short_bias else "Own"
            code = f"""
signal = pd.Series(0.0, index=df.index)
short_ma = df["close"].rolling({short_window}).mean()
long_ma = df["close"].rolling({long_window}).mean()
signal = {multiplier}(short_ma > long_ma).astype(float).fillna(0.0)
""".strip()
            summary = f"{stance_label} the asset while the {short_window}-day moving average is above the {long_window}-day moving average."
            assumptions = ["Fallback used a moving-average trend rule."]
        else:
            code = """
signal = pd.Series(1.0, index=df.index)
""".strip()
            summary = "Buy and hold the selected asset for the full backtest window."
            assumptions = ["Fallback used buy-and-hold because the prompt was too vague."]

    return GeneratedStrategy(summary=summary, assumptions=assumptions, warnings=warnings, code=code)


def validate_generated_code(code: str) -> None:
    if not code.strip():
        raise ValueError("The generated strategy code was empty.")
    if len(code) > 4_000:
        raise ValueError("The generated strategy code was unexpectedly long.")
    if "```" in code or "__" in code:
        raise ValueError("The generated strategy code used disallowed formatting or dunder access.")

    tree = ast.parse(code, mode="exec")
    for node in ast.walk(tree):
        if isinstance(node, BANNED_NODES):
            raise ValueError(f"Disallowed syntax detected: {type(node).__name__}.")
        if isinstance(node, ast.Name) and node.id in BANNED_IDENTIFIERS:
            raise ValueError(f"Disallowed identifier detected: {node.id}.")
        if isinstance(node, ast.Attribute) and node.attr in BANNED_IDENTIFIERS:
            raise ValueError(f"Disallowed attribute detected: {node.attr}.")
        if isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id in BANNED_IDENTIFIERS:
                raise ValueError(f"Disallowed callable detected: {node.func.id}.")
            if isinstance(node.func, ast.Attribute) and node.func.attr in BANNED_IDENTIFIERS:
                raise ValueError(f"Disallowed callable detected: {node.func.attr}.")


def execute_signal_code(code: str, df: pd.DataFrame) -> pd.Series:
    validate_generated_code(code)

    safe_globals = {"__builtins__": {"abs": abs, "float": float, "int": int, "len": len, "max": max, "min": min}}
    safe_locals = {
        "df": df.copy(),
        "pd": SafePandasProxy,
        "signal": pd.Series(0.0, index=df.index),
    }
    exec(code, safe_globals, safe_locals)

    signal = safe_locals.get("signal")
    if signal is None:
        raise ValueError("The generated strategy did not assign `signal`.")
    if not isinstance(signal, pd.Series):
        signal = pd.Series(signal, index=df.index)

    signal = signal.reindex(df.index).fillna(0.0).astype(float).clip(lower=-1.0, upper=1.0)
    return signal


def run_backtest(df: pd.DataFrame, signal: pd.Series, spec: NormalizedSpec) -> dict[str, Any]:
    asset_returns = df["close"].pct_change().fillna(0.0)
    shifted_signal = signal.shift(1).fillna(0.0).clip(lower=-1.0, upper=1.0)
    turnover = shifted_signal.diff().abs().fillna(shifted_signal.abs())
    trading_cost = turnover * ROUND_TRIP_COST
    strategy_returns = (shifted_signal * asset_returns) - trading_cost

    equity = (1.0 + strategy_returns).cumprod() * spec.initial_cash
    running_peak = equity.cummax()
    drawdown = (equity / running_peak) - 1.0

    years = len(strategy_returns) / TRADING_DAYS_PER_YEAR
    ending_value = float(equity.iloc[-1])
    cagr = 0.0
    if years > 0 and spec.initial_cash > 0 and ending_value > 0:
        cagr = (ending_value / spec.initial_cash) ** (1.0 / years) - 1.0

    daily_std = float(strategy_returns.std())
    sharpe_ratio = 0.0
    if not math.isclose(daily_std, 0.0, abs_tol=1e-12):
        sharpe_ratio = math.sqrt(TRADING_DAYS_PER_YEAR) * float(strategy_returns.mean()) / daily_std

    equity_curve = [
        {"date": index.strftime("%Y-%m-%d"), "equity": round(float(value), 2)}
        for index, value in equity.items()
    ]

    return {
        "cagr": round(float(cagr), 6),
        "sharpe_ratio": round(float(sharpe_ratio), 6),
        "max_drawdown": round(float(drawdown.min()), 6),
        "total_return": round((ending_value / spec.initial_cash) - 1.0, 6),
        "trades": int((turnover > 1e-10).sum()),
        "equity_curve": equity_curve,
    }


@app.get("/api/health")
def healthcheck() -> dict[str, Any]:
    return {
        "ok": True,
        "status": "healthy",
        "timestamp": datetime.utcnow().isoformat() + "Z",
    }


@app.post("/api/backtest")
def backtest(request: BacktestRequest) -> SuccessResponse | JSONResponse:
    request_id = str(uuid.uuid4())

    try:
        spec, warnings = build_smart_defaults(request)
    except ValueError as exc:
        return make_error(
            request_id,
            "validation",
            "INVALID_INPUT",
            str(exc),
            status_code=400,
        )

    try:
        df = fetch_price_history(spec)
    except ValueError as exc:
        return make_error(
            request_id,
            "data",
            "DATA_UNAVAILABLE",
            str(exc),
            status_code=400,
        )

    try:
        generated = generate_strategy_code(request.prompt, spec)
    except Exception as exc:
        generated = fallback_strategy_code(request.prompt, spec)
        warnings.append(f"OpenAI generation failed with: {exc.__class__.__name__}. The response used a deterministic fallback.")

    try:
        signal = execute_signal_code(generated.code, df)
        results = run_backtest(df, signal, spec)
    except ValueError as exc:
        return make_error(
            request_id,
            "execution",
            "STRATEGY_EXECUTION_FAILED",
            str(exc),
            status_code=400,
        )
    except Exception as exc:
        return make_error(
            request_id,
            "execution",
            "STRATEGY_EXECUTION_CRASHED",
            str(exc),
            status_code=500,
        )

    if not results["equity_curve"]:
        return make_error(
            request_id,
            "result-validation",
            "EMPTY_EQUITY_CURVE",
            "The backtest completed but did not produce an equity curve.",
            status_code=500,
        )

    all_warnings = warnings + generated.warnings
    normalized_payload = spec.model_dump(mode="json")
    normalized_payload["assumptions"] = list(dict.fromkeys(spec.assumptions + generated.assumptions))

    return SuccessResponse(
        request_id=request_id,
        strategy_summary=generated.summary,
        normalized_spec=normalized_payload,
        generated_code=generated.code,
        results=results,
        warnings=all_warnings,
    )
