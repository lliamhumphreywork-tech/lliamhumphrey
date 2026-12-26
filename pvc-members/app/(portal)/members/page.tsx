import { unstable_cache } from "next/cache"
import { db } from "@/lib/db"
import { MemberCard } from "@/components/members/MemberCard"

export const metadata = { title: "Members — PVC Members" }

const getMembers = unstable_cache(
  () => db.user.findMany({
    orderBy: [{ isOnline: "desc" }, { createdAt: "desc" }],
    include: { _count: { select: { posts: true } } },
  }),
  ["members-list-v2"],
  { revalidate: 30, tags: ["members"] }
)

export default async function MembersPage() {
  const members = await getMembers()

  const online = members.filter((m) => m.isOnline)
  const offline = members.filter((m) => !m.isOnline)

  return (
    <div className="page-container" style={{ maxWidth: 900, margin: "0 auto", padding: "28px 24px" }}>
      <div style={{
        position: "relative", overflow: "hidden", marginBottom: 32, padding: "26px 28px",
        borderRadius: 16, border: "1px solid var(--border)",
        background: "linear-gradient(135deg, rgba(123,45,110,0.45), rgba(123,45,110,0.05) 70%), var(--bg-elevated)",
      }}>
        <svg viewBox="235 220 610 590" aria-hidden="true" style={{ position: "absolute", right: -30, bottom: -50, width: 200, opacity: 0.07, pointerEvents: "none" }}><path fill="#fff" d="M245,230 L345,230 Q480,400 540,640 Q600,400 735,230 L835,230 Q620,470 556,792 L524,792 Q460,470 245,230 Z" /></svg>
        <div style={{ fontSize: 11, letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--plum-soft)", marginBottom: 8 }}>The room</div>
        <h1 style={{ fontFamily: "Syne, sans-serif", fontSize: 26, fontWeight: 700, letterSpacing: "-0.01em", marginBottom: 6 }}>
          Members
        </h1>
        <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>
          {members.length} member{members.length !== 1 ? "s" : ""} in the club{online.length > 0 ? ` · ${online.length} online now` : ""}
        </p>
      </div>

      {online.length > 0 && (
        <div style={{ marginBottom: 32 }}>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "var(--text-muted)",
              marginBottom: 12,
              display: "flex",
              alignItems: "center",
              gap: 6,
            }}
          >
            <div style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--success)" }} />
            Online now
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
              gap: 12,
            }}
          >
            {online.map((m) => (
              <MemberCard key={m.id} member={m} />
            ))}
          </div>
        </div>
      )}

      {offline.length > 0 && (
        <div>
          {online.length > 0 && (
            <div
              style={{
                fontSize: 11,
                fontWeight: 600,
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                color: "var(--text-muted)",
                marginBottom: 12,
              }}
            >
              All members
            </div>
          )}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
              gap: 12,
            }}
          >
            {offline.map((m) => (
              <MemberCard key={m.id} member={m} />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
