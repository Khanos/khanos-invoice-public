import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getUserDefaultsFromDb, saveUserDefaults } from "@/lib/db";
import { mergeWithPlaceholderDefaults } from "@/lib/userDefaults";
import { parseInvoiceData } from "@/lib/invoiceValidation";
import { logServerError } from "@/lib/serverErrors";

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const defaults = await getUserDefaultsFromDb(user.id);
    return NextResponse.json(mergeWithPlaceholderDefaults(defaults), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    logServerError("Error fetching user defaults", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const reader = request.body?.getReader();
    if (!reader) return NextResponse.json({ error: "Missing body" }, { status: 400 });
    let body: unknown;
    try {
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let size = 0;
      let json = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 1024 * 1024) {
          await reader.cancel();
          return NextResponse.json({ error: "Defaults too large" }, { status: 413 });
        }
        json += decoder.decode(value, { stream: true });
      }
      body = JSON.parse(json + decoder.decode());
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    // Templates can have empty metadata; saved invoices still require it.
    const data = parseInvoiceData(body, true);
    if (!data || data.exchangeRate <= 0) {
      return NextResponse.json({ error: "Invalid invoice defaults" }, { status: 400 });
    }
    if (!(await saveUserDefaults(user.id, data))) {
      return NextResponse.json({ error: "Failed to save defaults" }, { status: 500 });
    }
    return NextResponse.json(mergeWithPlaceholderDefaults(data), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    logServerError("Error saving user defaults", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
