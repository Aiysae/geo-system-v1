# 模型品牌图标

模型与渠道身份使用本目录中的本地资源，不使用在线热链。`ModelIdentity` 将图标和名称一起显示；品牌图形采用 `object-contain` 保持完整比例。

## 现有资源

`doubao.png`、`deepseek.ico`、`qwen.png`、`kimi.ico`、`ernie.ico`、`hunyuan.ico`、`zhipu.svg` 沿用仓库既有文件，本次未更换图形。原始来源未在仓库中记录。

Z-Image 系列使用开发团队 [Tongyi-MAI](https://github.com/Tongyi-MAI/Z-Image) 的[组织头像](https://avatars.githubusercontent.com/u/246097416?v=4)，本地文件为 `tongyi-mai.png`。

## 新增资源

以下 SVG 来自 [LobeHub Icons](https://github.com/lobehub/lobe-icons)，固定于提交 `ea434b96e75813517b377825e01c0df61dee8836`，2026-11-04 获取。它们是开源图标库中的品牌标识资产，并非本项目自行绘制的官方标识；品牌商标权归各品牌所有。

| 本地文件 | 上游文件 |
| --- | --- |
| `openai.svg` | [openai.svg](https://github.com/lobehub/lobe-icons/blob/ea434b96e75813517b377825e01c0df61dee8836/packages/static-svg/icons/openai.svg) |
| `claude.svg` | [claude-color.svg](https://github.com/lobehub/lobe-icons/blob/ea434b96e75813517b377825e01c0df61dee8836/packages/static-svg/icons/claude-color.svg) |
| `gemini.svg` | [gemini-color.svg](https://github.com/lobehub/lobe-icons/blob/ea434b96e75813517b377825e01c0df61dee8836/packages/static-svg/icons/gemini-color.svg) |
| `minimax.svg` | [minimax-color.svg](https://github.com/lobehub/lobe-icons/blob/ea434b96e75813517b377825e01c0df61dee8836/packages/static-svg/icons/minimax-color.svg) |

原始 SVG 未修改。MIT 许可副本见 `LICENSE.lobe-icons.txt`。

## 未知模型与自定义渠道

未匹配品牌的型号使用 Lucide `Cpu`；中转站使用 Lucide `Network`。这两种都是功能语义图标，**不是官方 logo**。提示文字说明“通用模型／渠道图标，非官方标识”，旁边始终保留实际型号或渠道名称；不把渠道名猜测成品牌。
