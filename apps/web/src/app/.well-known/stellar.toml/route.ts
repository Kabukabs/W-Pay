import { NextResponse } from "next/server";
import { buildStellarToml } from "../../../../lib/stellar-toml";

export const dynamic = "force-dynamic";

export function GET() {
  try {
    const body = buildStellarToml(process.env);
    return new NextResponse(body, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=300",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid stellar.toml configuration";
    return new NextResponse(`# Configuration error: ${message}\n`, {
      status: 500,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }
}
