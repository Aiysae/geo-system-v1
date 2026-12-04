import "server-only"

import sharp from "sharp"
import DecodeHintType from "@zxing/library/cjs/core/DecodeHintType"
import NotFoundException from "@zxing/library/cjs/core/NotFoundException"
import RGBLuminanceSource from "@zxing/library/cjs/core/RGBLuminanceSource"
import HybridBinarizer from "@zxing/library/cjs/core/common/HybridBinarizer"
import FinderPatternFinder from "@zxing/library/cjs/core/qrcode/detector/FinderPatternFinder"
import type FinderPatternInfo from "@zxing/library/cjs/core/qrcode/detector/FinderPatternInfo"
import type { ImageTextPageKind } from "@/types/image-text"

export function imageTextBackgroundPrompt(brief: string, kind?: ImageTextPageKind): string {
  // Z-Image accepts a positive prompt. Keep the scene direction first instead of
  // appending the video's list of unwanted objects as more image content.
  const space = kind === "process" ? "画面左侧留出均匀、低细节空间，视觉主体在右侧"
    : kind === "brand" || kind === "scenarios" ? "画面右侧留出均匀、低细节空间，视觉主体在左侧"
    : kind === "case" ? "画面下半部留出均匀、低细节空间，视觉主体在上部"
    : kind === "capability" || kind === "metrics" || kind === "checklist" ? "画面上半部留出均匀、低细节空间，视觉主体在下部"
    : "画面留出均匀、低细节空间，视觉主体与留白自然衔接"
  return `竖版三比四编辑式图文背景，围绕本页主题设计具有真实质感的完整画面，色彩和层次协调，${space}，供后期叠加文字。画面只呈现自然场景与材质，不叠加图形标记、广告元素或文字。场景描述：${brief}`
}

function hasQrGeometry(found: FinderPatternInfo): boolean {
  const origin = found.getTopLeft(), right = found.getTopRight(), bottom = found.getBottomLeft()
  const x = [right.getX() - origin.getX(), right.getY() - origin.getY()]
  const y = [bottom.getX() - origin.getX(), bottom.getY() - origin.getY()]
  const a = Math.hypot(...x), b = Math.hypot(...y)
  const sizes = [origin, right, bottom].map(point => point.getEstimatedModuleSize())
  const moduleSize = sizes.reduce((sum, value) => sum + value, 0) / 3
  // Three isolated square motifs need not be a QR code. Require comparable
  // finder sizes and two near-perpendicular legs of plausible QR dimensions.
  return Math.min(...sizes) > 0 && Math.max(...sizes) / Math.min(...sizes) <= 1.6
    && Math.min(a, b) / moduleSize >= 10 && Math.max(a, b) / moduleSize <= 190
    && Math.max(a, b) / Math.min(a, b) <= 1.8
    && Math.abs(x[0] * y[0] + x[1] * y[1]) / (a * b) <= 0.3
}

/** A local QR-pattern check, not a guarantee that every generated mark is found. */
export async function assertImageTextBackground(buffer: Buffer): Promise<void> {
  if (!buffer.length || buffer.length > 12 * 1024 * 1024) throw new Error("背景图片检查失败：图片为空或超过 12MB，本次配图积分将退回")
  let detected = false
  try {
    const { data, info } = await sharp(buffer, { failOn: "warning", limitInputPixels: 40_000_000 })
      .rotate().flatten({ background: "#ffffff" })
      .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
      .greyscale().raw().toBuffer({ resolveWithObject: true })
    const source = new RGBLuminanceSource(new Uint8ClampedArray(data), info.width, info.height)
    for (const luminance of [source, source.invert()]) {
      try {
        const matrix = new HybridBinarizer(luminance).getBlackMatrix()
        // Locate the three finder patterns without decoding: AI-drawn codes can
        // look convincing while having invalid dimensions or unreadable data.
        const found = new FinderPatternFinder(matrix, { foundPossibleResultPoint() {} })
          .find(new Map([[DecodeHintType.TRY_HARDER, true]]))
        if (hasQrGeometry(found)) { detected = true; break }
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error
      }
    }
  } catch {
    throw new Error("背景图片检查未完成，本次配图积分将退回，请重试或上传确认过的图片")
  }
  if (detected) throw new Error("生成的背景含疑似二维码图案，已拦截；本次配图积分将退回。请修改背景描述后重试，或上传确认过的图片")
}
