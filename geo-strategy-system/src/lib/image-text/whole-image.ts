import type { ImageTextDocument, ImageTextPage } from "@/types/image-text"
import { imageTextPageVisibleText, imageTextPageTextCount, IMAGE_TEXT_MAX_PAGE_TEXT_CHARS } from "./document"

/** The provider creates the complete page, including exact copy. No overlay is added. */
export function imageTextWholeImagePrompt(document: ImageTextDocument, page: ImageTextPage, visualBrief: string): string {
  const count = imageTextPageTextCount(page)
  if (count > IMAGE_TEXT_MAX_PAGE_TEXT_CHARS) throw new Error(`本页文字共 ${count} 字，请精简至 49 字以内`)
  return [
    `竖版3:4中文杂志海报，米白纸感底色，深墨色字体，${document.accentColor}点缀，精致立体插画与文字一体生成。`,
    "海报上的全部文字如下，逐字准确呈现，每行只出现一次：",
    `“${imageTextPageVisibleText(page)}”`,
    `视觉主体：${visualBrief}`,
    "排版疏朗，大面积留白；第一行是醒目的特大标题，其余行较小但手机阅读清晰。所有物体表面留白，背景不含文字。",
    "仅呈现以上引号中的文字，不画引号，不另添小字、界面标签、页码、网址或二维码。",
  ].filter(Boolean).join("\n")
}
