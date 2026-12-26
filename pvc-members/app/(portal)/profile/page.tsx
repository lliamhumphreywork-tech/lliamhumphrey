import { auth } from "@/auth"
import { db } from "@/lib/db"
import { ProfileForm } from "./ProfileForm"

export const metadata = { title: "Profile — PVC Members" }

export default async function ProfilePage() {
  const session = await auth()
  const user = await db.user.findUnique({ where: { id: (session?.user?.id) ?? "" } })
  if (!user) return null

  return (
    <div className="page-container" style={{ maxWidth: 640, margin: "0 auto", padding: "28px 24px" }}>
      <div style={{
        position: "relative", overflow: "hidden", marginBottom: 28, padding: "22px 24px",
        borderRadius: 16, border: "1px solid var(--border)",
        background: "linear-gradient(135deg, rgba(123,45,110,0.4), rgba(123,45,110,0.05) 70%), var(--bg-elevated)",
      }}>
        <svg viewBox="235 220 610 590" aria-hidden="true" style={{ position: "absolute", right: -30, bottom: -50, width: 200, opacity: 0.07, pointerEvents: "none" }}><path fill="#fff" d="M245,230 L345,230 Q480,400 540,640 Q600,400 735,230 L835,230 Q620,470 556,792 L524,792 Q460,470 245,230 Z" /></svg>
        <h1 style={{ fontFamily: "Syne, sans-serif", fontSize: 24, fontWeight: 700, letterSpacing: "-0.01em", marginBottom: 4 }}>
          Your profile
        </h1>
        <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>
          How other members see you
        </p>
      </div>
      <ProfileForm user={user} />
    </div>
  )
}
