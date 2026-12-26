"use client"

import { useState } from "react"
import { X } from "lucide-react"

const ROLES = ["Setter", "Closer", "Editor", "Developer", "Ads", "Designer", "Operations", "Other"]

const field: React.CSSProperties = {
  width: "100%", padding: "10px 12px", borderRadius: 10, border: "1px solid var(--border)",
  background: "var(--bg-elevated)", color: "var(--text-primary)", fontSize: 16, outline: "none", fontFamily: "inherit",
}
const label: React.CSSProperties = { fontSize: 12, color: "var(--text-secondary)", marginBottom: 6, display: "block" }

export function AskForTalent() {
  const [open, setOpen] = useState(false)
  const [roles, setRoles] = useState<string[]>([])
  const [f, setF] = useState({ other: "", details: "" })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")
  const [done, setDone] = useState(false)
  const set = (k: string, v: string) => setF(p => ({ ...p, [k]: v }))
  const toggle = (r: string) => setRoles(p => (p.includes(r) ? p.filter(x => x !== r) : [...p, r]))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setErr("")
    if (!roles.length) return setErr("Pick at least one role.")
    if (roles.includes("Other") && !f.other.trim()) return setErr("Tell us what other role you need.")
    setBusy(true)
    try {
      const r = await fetch("/api/talent-request", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...f, roles }) })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d.error || "Something went wrong.")
      setDone(true)
    } catch (x: any) {
      setErr(x.message || "Something went wrong.")
    } finally {
      setBusy(false)
    }
  }

  function close() {
    setOpen(false)
    if (done) { setDone(false); setRoles([]); setF({ other: "", details: "" }) }
  }

  const pill = (active: boolean): React.CSSProperties => ({
    padding: "6px 13px", borderRadius: 99, fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit",
    border: `1px solid ${active ? "#9B4D8E" : "var(--border)"}`, background: active ? "rgba(123,45,110,0.25)" : "transparent",
    color: active ? "#fff" : "var(--text-secondary)",
  })

  return (
    <>
      <button onClick={() => setOpen(true)} style={{
        padding: "8px 16px", borderRadius: 99, border: 0, background: "#f5f5f5", color: "#111",
        fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit",
      }}>
        Can't see who you need?
      </button>

      {open && (
        <div onClick={close} style={{ position: "fixed", inset: 0, zIndex: 80, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "flex-end", justifyContent: "center", padding: 0 }}>
          <div onClick={e => e.stopPropagation()} style={{
            width: "100%", maxWidth: 520, maxHeight: "92vh", overflowY: "auto", background: "var(--bg-base)",
            border: "1px solid var(--border)", borderRadius: "20px 20px 0 0", padding: "22px 22px calc(26px + env(safe-area-inset-bottom, 0px))",
          }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 16 }}>
              <div>
                <div style={{ fontFamily: "Syne, sans-serif", fontSize: 20, fontWeight: 700 }}>{done ? "Request sent" : "Ask for talent"}</div>
                <div style={{ fontSize: 13, color: "var(--text-secondary)", marginTop: 4 }}>
                  {done ? "We will message you with matches." : "Can't see who you need? Tell us and we will find them. Members hire free."}
                </div>
              </div>
              <button onClick={close} aria-label="Close" style={{ background: "none", border: 0, color: "var(--text-muted)", cursor: "pointer" }}><X size={18} /></button>
            </div>

            {!done && (
              <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div>
                  <label style={label}>Who do you need?</label>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                    {ROLES.map(r => <button type="button" key={r} onClick={() => toggle(r)} style={pill(roles.includes(r))}>{r}</button>)}
                  </div>
                </div>
                {roles.includes("Other") && (
                  <div><label style={label}>What other role?</label><input style={field} value={f.other} onChange={e => set("other", e.target.value)} /></div>
                )}
                <div><label style={label}>Anything we should know (optional)</label><textarea style={{ ...field, minHeight: 80, resize: "vertical" }} value={f.details} onChange={e => set("details", e.target.value)} /></div>
                {err && <div style={{ fontSize: 13, color: "#ef4444" }}>{err}</div>}
                <button type="submit" disabled={busy} style={{
                  padding: "12px", borderRadius: 99, border: 0, background: "#f5f5f5", color: "#111",
                  fontSize: 14, fontWeight: 700, cursor: busy ? "default" : "pointer", opacity: busy ? 0.6 : 1, fontFamily: "inherit",
                }}>{busy ? "Sending..." : "Send request"}</button>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  )
}
