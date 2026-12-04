import { PERSONA_PORTRAIT_MAX_LENGTH } from "@/lib/audience-personas"

export async function preparePersonaPortrait(file: File): Promise<string> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    throw new Error("请选择 PNG、JPEG 或 WebP 格式的形象图片。")
  }
  const image = new Image()
  const url = URL.createObjectURL(file)
  try {
    image.src = url
    try {
      await image.decode()
    } catch {
      throw new Error("这张图片读取失败，请检查原文件或选择另一张图。")
    }
    const size = 160
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = size
    const context = canvas.getContext("2d")
    if (!context) throw new Error("浏览器未能处理图片，请重新选择。")
    const scale = size / Math.max(image.naturalWidth, image.naturalHeight)
    const width = image.naturalWidth * scale
    const height = image.naturalHeight * scale
    context.imageSmoothingQuality = "high"
    context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height)
    for (const quality of [0.9, 0.75, 0.55, 0.35, 0.15]) {
      const data = canvas.toDataURL("image/webp", quality)
      if (!data.startsWith("data:image/webp;base64,")) throw new Error("当前浏览器无法导出 WebP，请在桌面工作台或 Chrome 中上传。")
      if (data.length <= PERSONA_PORTRAIT_MAX_LENGTH) return data
    }
    throw new Error("形象图缩小后仍超过 24 KB，请裁出角色或选择背景更简洁的图片。")
  } finally {
    URL.revokeObjectURL(url)
  }
}
