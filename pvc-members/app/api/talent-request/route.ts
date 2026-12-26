import { NextResponse } from "next/server"
import { auth } from "@/auth"

const ENQUIRY_URL = "https://privatevictoriesclub.com/api/recruitment-enquiry"

// Members ask for talent here. We pass it to the same intake as the website form,
// so it lands in the CRM Talent tab and pings Slack, marked as a PVC member.
export async function POST(req: Request) {
  const session = await auth()
  if (!session?.user?.email) return NextResponse.json({ error: "Please sign in again." }, { status: 401 })

  let b: any
  try { b = await req.json() } catch { return NextResponse.json({ error: "Invalid request." }, { status: 400 }) }

  const payload = {
    name: session.user.name || session.user.email.split("@")[0],
    email: session.user.email,
    company: b.company,
    whatsapp: b.whatsapp,
    site: b.site,
    roles: b.roles,
    other: b.other,
    hires: b.hires,
    timeline: b.timeline,
    engagement: b.engagement,
    member: "Yes",
    details: ["Sent from the member portal.", String(b.details ?? "").trim()].filter(Boolean).join("\n\n"),
  }

  try {
    const r = await fetch(ENQUIRY_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
    const data = await r.json().catch(() => ({}))
    if (!r.ok) return NextResponse.json({ error: data.error || "Something went wrong. Try again." }, { status: r.status })
    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json({ error: "Could not send. Try again in a minute." }, { status: 502 })
  }
}
