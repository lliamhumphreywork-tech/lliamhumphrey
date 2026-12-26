import { auth } from "@/auth"
import { db } from "@/lib/db"
import { PostComposer } from "@/components/feed/PostComposer"
import { FeedClient } from "@/components/feed/FeedClient"
import { IntroNudge } from "@/components/feed/IntroNudge"

export const metadata = { title: "Feed — PVC Members" }

export default async function FeedPage() {
  const session = await auth()
  const userId = (session?.user?.id) ?? ""
  const role = (session!.user as any).role

  const [currentUser, posts] = await Promise.all([
    db.user.findUnique({ where: { id: userId }, select: { avatar: true, name: true, createdAt: true, _count: { select: { posts: true } } } }),
    db.post.findMany({
      orderBy: [{ isPinned: "desc" }, { createdAt: "desc" }],
      take: 20,
      include: {
        author: { select: { id: true, name: true, email: true, avatar: true, role: true } },
        space: { select: { id: true, name: true, slug: true } },
        comments: {
          include: { author: { select: { id: true, name: true, email: true, avatar: true, role: true } } },
          orderBy: { createdAt: "asc" },
          take: 10,
        },
        reactions: { select: { emoji: true, userId: true } },
        _count: { select: { comments: true, reactions: true } },
      },
    }),
  ])

  return (
    <div>
      {/* Feed header */}
      <div style={{ borderBottom: "1px solid var(--border-subtle)", background: "var(--bg-surface)" }}>
        <div className="page-container" style={{ maxWidth: 720, margin: "0 auto", padding: "16px 24px 0" }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: 10 }}>
            <svg viewBox="235 220 610 590" aria-hidden="true" style={{ width: 18, height: 18, alignSelf: "center", flexShrink: 0 }}>
              <path fill="#9B4D8E" d="M245,230 L345,230 Q480,400 540,640 Q600,400 735,230 L835,230 Q620,470 556,792 L524,792 Q460,470 245,230 Z" />
            </svg>
            <h1 style={{ fontFamily: "Syne, sans-serif", fontSize: 20, fontWeight: 800, color: "var(--text-primary)", letterSpacing: "-0.02em" }}>
              {currentUser?.name ? `Welcome back, ${currentUser.name.split(" ")[0]}` : "Feed"}
            </h1>
            <span className="feed-header-subtitle" style={{ fontSize: 12.5, color: "var(--text-muted)", letterSpacing: "0.01em" }}>
              What&apos;s happening in the community
            </span>
          </div>
          <div style={{ display: "flex", gap: 24 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--text-primary)", paddingBottom: 8, borderBottom: "2px solid var(--accent)", letterSpacing: "0.02em" }}>
              All posts
            </div>
          </div>
        </div>
      </div>

      <div className="page-container" style={{ maxWidth: 720, margin: "0 auto", padding: "24px 24px" }}>
      {(() => {
        if (!currentUser) return null
        const daysSinceJoin = (Date.now() - new Date(currentUser.createdAt).getTime()) / (1000 * 60 * 60 * 24)
        if (currentUser._count.posts === 0 && daysSinceJoin <= 30) {
          return <IntroNudge name={currentUser.name} />
        }
        return null
      })()}
      <PostComposer composerAvatar={currentUser?.avatar} />
      <FeedClient initialPosts={posts as any} currentUserId={userId} currentUserRole={role} />
      </div>
    </div>
  )
}
