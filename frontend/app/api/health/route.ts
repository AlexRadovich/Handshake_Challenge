import { NextResponse } from "next/server";

const backendUrl =
  process.env.BACKEND_URL ??
  process.env.NEXT_PUBLIC_BACKEND_URL ??
  "http://127.0.0.1:8000";

export async function GET() {
  try {
    const upstream = await fetch(`${backendUrl}/api/health`, {
      cache: "no-store",
    });

    const payload = await upstream.json();

    return NextResponse.json(
      {
        ok: true,
        backend_url: backendUrl,
        upstream_status: upstream.status,
        backend_payload: payload,
      },
      { status: 200 },
    );
  } catch {
    return NextResponse.json(
      {
        ok: false,
        backend_url: backendUrl,
        stage: "network",
        error_code: "BACKEND_UNREACHABLE",
        message: `Could not reach the backend at ${backendUrl}.`,
      },
      { status: 502 },
    );
  }
}
