"use client"

import { useState } from "react"
import { Images } from "lucide-react"
import { Button } from "@/components/ui/button"
import { imageTextSourceKey, type ImageTextArticleSource } from "@/components/image-text/image-text-client"
import { buildWorkspaceResultUrl, WORKSPACE_NAVIGATION_EVENT } from "@/lib/workspace-navigation"

export default function ArticleToImageTextButton({
  clientId, title, markdown, articleId, audiencePersonaId, disabled = false, compact = false,
}: ImageTextArticleSource & { clientId: string; disabled?: boolean; compact?: boolean }) {
  const [error, setError] = useState("")

  function openImageText() {
    try {
      const teamId = new URL(window.location.href).searchParams.get("teamId") || undefined
      sessionStorage.setItem(imageTextSourceKey(clientId, teamId), JSON.stringify({ title, markdown, articleId, audiencePersonaId }))
      window.dispatchEvent(new CustomEvent(WORKSPACE_NAVIGATION_EVENT, {
        detail: { url: buildWorkspaceResultUrl({ clientId, teamId, module: "imageText", view: "from-article" }) },
      }))
    } catch {
      setError("文章未带入，请检查浏览器存储后重试")
    }
  }

  return <span className="inline-flex flex-col items-start gap-1">
    <Button type="button" size={compact ? "icon" : "sm"} variant="outline" onClick={openImageText}
      disabled={disabled || !markdown.trim()} title="用当前文章版本制作图文" aria-label="转成图文"
      className={compact ? "h-8 w-8" : undefined}>
      <Images className="h-3.5 w-3.5" />{!compact && "转成图文"}
    </Button>
    {error && <span role="alert" className="max-w-60 text-xs text-rose-600">{error}</span>}
  </span>
}
