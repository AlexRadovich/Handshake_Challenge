import { NextRequest, NextResponse } from "next/server";

const backendUrl =
  process.env.BACKEND_URL ??
  process.env.NEXT_PUBLIC_BACKEND_URL ??
  "http://127.0.0.1:8000";

export async function POST(request: NextRequest) {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {
        ok: false,
        request_id: "next-route",
        stage: "validation",
        error_code: "INVALID_JSON",
        message: "The request body was not valid JSON.",
      },
      { status: 400 },
    );
  }

  try {
    const upstream = await fetch(`${backendUrl}/api/backtest`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
    });

    const text = await upstream.text();

    return new NextResponse(text, {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("content-type") ?? "application/json",
      },
    });
  } catch {
    return NextResponse.json(
      {
        ok: false,
        request_id: "next-route",
        stage: "network",
        error_code: "BACKEND_UNREACHABLE",
        message: `Could not reach the backend at ${backendUrl}. Check BACKEND_URL and make sure the FastAPI server is running.`,
      },
      { status: 502 },
    );
  }
}
