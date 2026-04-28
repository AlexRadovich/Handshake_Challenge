"use client";

import type { FormEvent } from "react";
import { useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

type EntryMode = "beginner" | "pro";
type TradeAction = "Buy" | "Sell";
type PriceMove = "drops" | "rises";

type BeginnerDraft = {
  action: TradeAction;
  ticker: string;
  move: PriceMove;
  percent: string;
  days: string;
};

type EquityPoint = {
  date: string;
  equity: number;
};

type NormalizedSpec = {
  ticker: string;
  start_date: string;
  end_date: string;
  initial_cash: number;
  assumptions: string[];
};

type BacktestResults = {
  cagr: number;
  sharpe_ratio: number;
  max_drawdown: number;
  total_return: number;
  trades: number;
  equity_curve: EquityPoint[];
};

type SuccessResponse = {
  ok: true;
  request_id: string;
  strategy_summary: string;
  normalized_spec: NormalizedSpec;
  generated_code: string;
  results: BacktestResults;
  warnings: string[];
};

type ErrorResponse = {
  ok: false;
  request_id: string;
  stage: string;
  error_code: string;
  message: string;
  details?: Record<string, unknown>;
};

const starterStrategies = [
  {
    label: "Buy Apple on dips",
    prompt: "Buy Apple when it dips.",
  },
  {
    label: "SPY trend filter",
    prompt: "Own SPY when the close is above its 50-day moving average and hold cash otherwise.",
  },
  {
    label: "Tesla MA crossover",
    prompt:
      "Buy Tesla when the 20-day moving average crosses above the 100-day moving average.",
  },
];

const seedCurve: EquityPoint[] = [
  { date: "Start", equity: 100000 },
  { date: "Month 3", equity: 102400 },
  { date: "Month 6", equity: 108900 },
  { date: "Month 9", equity: 106200 },
  { date: "Month 12", equity: 114850 },
];

const initialBeginnerDraft: BeginnerDraft = {
  action: "Buy",
  ticker: "AAPL",
  move: "drops",
  percent: "5",
  days: "3",
};

function formatPercent(value?: number) {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return "--";
  }

  return `${(value * 100).toFixed(2)}%`;
}

function formatRatio(value?: number) {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return "--";
  }

  return value.toFixed(2);
}

function formatEquity(value?: number) {
  if (typeof value !== "number" || Number.isNaN(value)) {
    return "--";
  }

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

function buildBeginnerPrompt(draft: BeginnerDraft) {
  const ticker = draft.ticker.trim().toUpperCase();
  const percent = draft.percent.trim();
  const days = draft.days.trim();
  const stance =
    draft.action === "Sell"
      ? "Interpret Sell as taking a short position, not merely exiting to cash."
      : "Interpret Buy as taking a long position.";

  return `I want to ${draft.action} ${ticker} when it ${draft.move} by ${percent}% over ${days} trading days. Use only that ticker. ${stance}`;
}

export default function Page() {
  const [mode, setMode] = useState<EntryMode>("beginner");
  const [beginnerDraft, setBeginnerDraft] = useState<BeginnerDraft>(initialBeginnerDraft);
  const [proPrompt, setProPrompt] = useState("");
  const [result, setResult] = useState<SuccessResponse | null>(null);
  const [error, setError] = useState<ErrorResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const ticker = beginnerDraft.ticker.trim().toUpperCase();
  const percentValue = Number(beginnerDraft.percent);
  const daysValue = Number(beginnerDraft.days);

  const beginnerIsValid =
    ticker.length > 0 &&
    Number.isFinite(percentValue) &&
    percentValue > 0 &&
    Number.isFinite(daysValue) &&
    Number.isInteger(daysValue) &&
    daysValue > 0;

  const activePrompt =
    mode === "beginner"
      ? beginnerIsValid
        ? buildBeginnerPrompt(beginnerDraft)
        : ""
      : proPrompt.trim();

  const chartData = useMemo(() => {
    const points = result?.results.equity_curve?.length ? result.results.equity_curve : seedCurve;
    return points.map((point) => ({
      ...point,
      equityLabel: formatEquity(point.equity),
    }));
  }, [result]);

  function updateBeginnerDraft<Key extends keyof BeginnerDraft>(
    key: Key,
    value: BeginnerDraft[Key],
  ) {
    setBeginnerDraft((current) => ({
      ...current,
      [key]: key === "ticker" && typeof value === "string" ? value.toUpperCase() : value,
    }));
  }

  function loadStarterPrompt(prompt: string) {
    setMode("pro");
    setProPrompt(prompt);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activePrompt) {
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const response = await fetch("/api/backtest", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ prompt: activePrompt }),
      });

      const rawBody = await response.text();
      let payload: SuccessResponse | ErrorResponse | null = null;

      if (rawBody) {
        try {
          payload = JSON.parse(rawBody) as SuccessResponse | ErrorResponse;
        } catch {
          if (response.ok) {
            throw new Error("The server returned a malformed response.");
          }
        }
      }

      if (!response.ok) {
        if (payload && "ok" in payload && payload.ok === false) {
          setResult(null);
          setError(payload);
          return;
        }
        throw new Error(rawBody || `Backtest request failed with status ${response.status}.`);
      }

      if (!payload || !("ok" in payload) || payload.ok === false) {
        throw new Error("The server returned an empty response.");
      }

      setResult(payload);
      setError(null);
    } catch (submissionError) {
      const message =
        submissionError instanceof Error
          ? submissionError.message
          : "Something went wrong while running the backtest.";

      setResult(null);
      setError({
        ok: false,
        request_id: "client-side",
        stage: "network",
        error_code: "REQUEST_FAILED",
        message,
      });
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100">
      <div className="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-8 px-6 py-10 lg:px-10">
        <section className="grid gap-8 lg:grid-cols-[1.05fr_0.95fr]">
          <div className="space-y-4">
            <div className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-emerald-300">
              Plain-English Quant
            </div>
            <div className="space-y-3">
              <h1 className="text-4xl font-semibold text-white sm:text-5xl">
                Describe a strategy like a PM, or let the UI do the sentence-building.
              </h1>
              <p className="max-w-2xl text-sm leading-6 text-zinc-400 sm:text-base">
                Beginner Mode guides the request into a clean strategy sentence. Pro Mode
                stays wide open when you want to write the whole thing yourself.
              </p>
            </div>
          </div>

          <form
            onSubmit={handleSubmit}
            className="rounded-2xl border border-white/10 bg-white/5 p-5 shadow-2xl shadow-black/20 backdrop-blur"
          >
            <div className="space-y-5">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setMode("beginner")}
                  className={`rounded-full px-4 py-2 text-sm font-medium transition ${
                    mode === "beginner"
                      ? "bg-emerald-400 text-zinc-950"
                      : "border border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-emerald-400 hover:text-white"
                  }`}
                >
                  Beginner Mode
                </button>
                <button
                  type="button"
                  onClick={() => setMode("pro")}
                  className={`rounded-full px-4 py-2 text-sm font-medium transition ${
                    mode === "pro"
                      ? "bg-emerald-400 text-zinc-950"
                      : "border border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-emerald-400 hover:text-white"
                  }`}
                >
                  Pro Mode
                </button>
              </div>

              <div className="flex flex-wrap gap-2">
                {starterStrategies.map((strategy) => (
                  <button
                    key={strategy.label}
                    type="button"
                    onClick={() => loadStarterPrompt(strategy.prompt)}
                    className="rounded-full border border-zinc-700 bg-zinc-900 px-3 py-2 text-left text-xs font-medium text-zinc-200 transition hover:border-emerald-400 hover:text-white"
                  >
                    {strategy.label}
                  </button>
                ))}
              </div>

              {mode === "beginner" ? (
                <div className="space-y-4 rounded-2xl border border-white/10 bg-zinc-950/70 p-4">
                  <p className="text-sm font-medium text-zinc-300">Build the strategy sentence</p>
                  <div className="flex flex-wrap items-center gap-2 text-sm leading-7 text-zinc-200">
                    <span>I want to</span>
                    <select
                      value={beginnerDraft.action}
                      onChange={(event) =>
                        updateBeginnerDraft("action", event.target.value as TradeAction)
                      }
                      className="rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white outline-none focus:border-emerald-400"
                    >
                      <option value="Buy">Buy</option>
                      <option value="Sell">Sell</option>
                    </select>
                    <input
                      value={beginnerDraft.ticker}
                      onChange={(event) => updateBeginnerDraft("ticker", event.target.value)}
                      placeholder="AAPL"
                      className="w-24 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm uppercase text-white outline-none placeholder:text-zinc-500 focus:border-emerald-400"
                    />
                    <span>when it</span>
                    <select
                      value={beginnerDraft.move}
                      onChange={(event) =>
                        updateBeginnerDraft("move", event.target.value as PriceMove)
                      }
                      className="rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white outline-none focus:border-emerald-400"
                    >
                      <option value="drops">drops</option>
                      <option value="rises">rises</option>
                    </select>
                    <span>by</span>
                    <input
                      type="number"
                      min="0.1"
                      step="0.1"
                      value={beginnerDraft.percent}
                      onChange={(event) => updateBeginnerDraft("percent", event.target.value)}
                      className="w-24 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white outline-none focus:border-emerald-400"
                    />
                    <span>% over</span>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={beginnerDraft.days}
                      onChange={(event) => updateBeginnerDraft("days", event.target.value)}
                      className="w-24 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white outline-none focus:border-emerald-400"
                    />
                    <span>days.</span>
                  </div>

                  <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-100">
                    <p className="font-medium text-emerald-200">Prompt preview</p>
                    <p className="mt-2 leading-6">
                      {beginnerIsValid
                        ? activePrompt
                        : "Fill in ticker, percent, and days to generate the request."}
                    </p>
                  </div>
                </div>
              ) : (
                <label className="block space-y-2">
                  <span className="text-sm font-medium text-zinc-300">Strategy prompt</span>
                  <textarea
                    value={proPrompt}
                    onChange={(event) => setProPrompt(event.target.value)}
                    rows={10}
                    placeholder="Describe your entry, exit, sizing, universe, rebalance cadence, and risk filters..."
                    className="w-full resize-none rounded-2xl border border-zinc-800 bg-zinc-950 px-4 py-3 text-sm text-zinc-100 outline-none transition placeholder:text-zinc-500 focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/20"
                  />
                </label>
              )}

              <div className="flex items-center justify-between gap-4">
                <p className="text-xs text-zinc-500">
                  {mode === "beginner"
                    ? "Beginner Mode shapes the request so the backend gets explicit parameters."
                    : "Pro Mode is for free-form strategies and edge-case instructions."}
                </p>
                <button
                  type="submit"
                  disabled={isLoading || !activePrompt}
                  className="rounded-full bg-emerald-400 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-300 disabled:cursor-not-allowed disabled:bg-zinc-700 disabled:text-zinc-400"
                >
                  {isLoading ? "Running..." : "Run backtest"}
                </button>
              </div>

              {error ? (
                <div className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">
                  <p className="font-medium">{error.message}</p>
                  <p className="mt-2 text-xs text-red-100/80">
                    Stage: {error.stage} | Request ID: {error.request_id}
                  </p>
                </div>
              ) : null}
            </div>
          </form>
        </section>

        <section className="grid gap-4 sm:grid-cols-3">
          {[
            {
              label: "CAGR",
              value: formatPercent(result?.results.cagr),
              tone: "text-emerald-300",
            },
            {
              label: "Sharpe Ratio",
              value: formatRatio(result?.results.sharpe_ratio),
              tone: "text-sky-300",
            },
            {
              label: "Max Drawdown",
              value: formatPercent(result?.results.max_drawdown),
              tone: "text-rose-300",
            },
          ].map((metric) => (
            <article
              key={metric.label}
              className="rounded-2xl border border-white/10 bg-white/5 p-5"
            >
              <p className="text-sm text-zinc-400">{metric.label}</p>
              <p className={`mt-3 text-3xl font-semibold ${metric.tone}`}>{metric.value}</p>
              <p className="mt-2 text-xs text-zinc-500">
                {result ? "Latest backtest output" : "Waiting for a completed backtest"}
              </p>
            </article>
          ))}
        </section>

        <section className="rounded-2xl border border-white/10 bg-white/5 p-5">
          <div className="mb-5 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-xl font-semibold text-white">Equity curve</h2>
              <p className="text-sm text-zinc-400">
                {result?.results.equity_curve?.length
                  ? "Portfolio value across the returned backtest window."
                  : "Sample curve shown until the backend returns live results."}
              </p>
            </div>
            <div className="text-xs text-zinc-500">
              {isLoading ? "Updating chart..." : `${chartData.length} data points`}
            </div>
          </div>

          <div className="h-[360px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                <CartesianGrid stroke="rgba(255,255,255,0.08)" vertical={false} />
                <XAxis
                  dataKey="date"
                  stroke="#a1a1aa"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                />
                <YAxis
                  stroke="#a1a1aa"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                  tickFormatter={(value) => formatEquity(Number(value))}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#111827",
                    border: "1px solid rgba(255,255,255,0.12)",
                    borderRadius: 16,
                    color: "#f4f4f5",
                  }}
                  formatter={(value) => [formatEquity(Number(value)), "Equity"]}
                  labelStyle={{ color: "#d4d4d8" }}
                />
                <Line
                  type="monotone"
                  dataKey="equity"
                  stroke="#34d399"
                  strokeWidth={3}
                  dot={false}
                  activeDot={{ r: 5, fill: "#34d399", stroke: "#022c22" }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="grid gap-4 lg:grid-cols-[0.95fr_1.05fr]">
          <article className="rounded-2xl border border-white/10 bg-white/5 p-5">
            <h2 className="text-lg font-semibold text-white">Normalized assumptions</h2>
            {result ? (
              <div className="mt-4 space-y-4 text-sm text-zinc-300">
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="rounded-xl border border-white/10 bg-zinc-900/70 p-3">
                    <p className="text-xs uppercase tracking-[0.18em] text-zinc-500">Ticker</p>
                    <p className="mt-2 text-base font-medium text-white">
                      {result.normalized_spec.ticker}
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-zinc-900/70 p-3">
                    <p className="text-xs uppercase tracking-[0.18em] text-zinc-500">
                      Starting cash
                    </p>
                    <p className="mt-2 text-base font-medium text-white">
                      {formatEquity(result.normalized_spec.initial_cash)}
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-zinc-900/70 p-3">
                    <p className="text-xs uppercase tracking-[0.18em] text-zinc-500">
                      Start date
                    </p>
                    <p className="mt-2 text-base font-medium text-white">
                      {result.normalized_spec.start_date}
                    </p>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-zinc-900/70 p-3">
                    <p className="text-xs uppercase tracking-[0.18em] text-zinc-500">
                      End date
                    </p>
                    <p className="mt-2 text-base font-medium text-white">
                      {result.normalized_spec.end_date}
                    </p>
                  </div>
                </div>

                <div>
                  <p className="text-xs uppercase tracking-[0.18em] text-zinc-500">
                    Strategy summary
                  </p>
                  <p className="mt-2 leading-6 text-zinc-200">{result.strategy_summary}</p>
                </div>

                <div>
                  <p className="text-xs uppercase tracking-[0.18em] text-zinc-500">
                    Assumptions
                  </p>
                  <ul className="mt-2 space-y-2 text-zinc-300">
                    {result.normalized_spec.assumptions.map((item) => (
                      <li
                        key={item}
                        className="rounded-xl border border-white/10 bg-zinc-900/70 px-3 py-2"
                      >
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : (
              <p className="mt-4 text-sm leading-6 text-zinc-400">
                After a run, this panel shows the smart defaults the backend applied before
                the strategy code was generated.
              </p>
            )}
          </article>

          <article className="rounded-2xl border border-white/10 bg-white/5 p-5">
            <h2 className="text-lg font-semibold text-white">Warnings</h2>
            {result?.warnings.length ? (
              <ul className="mt-4 space-y-3 text-sm text-amber-100">
                {result.warnings.map((warning) => (
                  <li
                    key={warning}
                    className="rounded-xl border border-amber-500/20 bg-amber-500/10 px-3 py-2"
                  >
                    {warning}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm leading-6 text-zinc-400">
                Any fallback behavior, vagueness notices, or execution warnings will show up
                here instead of silently disappearing.
              </p>
            )}
          </article>
        </section>
      </div>
    </main>
  );
}
