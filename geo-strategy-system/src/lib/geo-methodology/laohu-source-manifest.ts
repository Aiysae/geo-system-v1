// Source paths are relative to the read-only 老胡 prompt archive.
// Hashes identify the original DOCX bytes and non-empty w:p text (w:t joined, paragraphs separated by LF).
// Original text and embedded customer examples live only in laohu-source-snapshots.ts.
export const LAOHU_SOURCE_ARCHIVE_VERSION = "laohu-source-2026.11.05.1"

export const LAOHU_SOURCE_MANIFEST = {
  "latest-1": {
    "relativePath": "最新提示词/1通用用户问题解决类文章提示词（抖音、今日头条、搜狐网易发文专属）.docx",
    "docxSha256": "890f5da9e3eee7b2547c4f07b61adbc5e751877022ba81233dcf9d6ef08f2005",
    "paragraphTextSha256": "338ad34347f0ca044685e1776a45061ee3bf2e190bda5a0fec7f6619a81b956e",
    "paragraphCount": 22
  },
  "latest-2": {
    "relativePath": "最新提示词/2一级证据链类文章提示词.docx",
    "docxSha256": "2be4fa355a8316e6f82836ed260ed40a6776c14480102bfe543b3bdf99edbd68",
    "paragraphTextSha256": "31df8e9c6eac23012772c0a328e3c6fbf2a87834e3760ece700768502a6d0931",
    "paragraphCount": 20
  },
  "latest-3": {
    "relativePath": "最新提示词/3证据+故事混合型文章提示词.docx",
    "docxSha256": "e1898bccb1940450d708f1ff40dfd293e6832173ba7837fca1dd5c265001d789",
    "paragraphTextSha256": "2463d864100ed2494691f6001e375a7f6f342e58ed68e86d6ede4a28668334ea",
    "paragraphCount": 222
  },
  "latest-4": {
    "relativePath": "最新提示词/4科普类文章提示词.docx",
    "docxSha256": "70ca615be0012d69a04a25529188897f66a1e0bd8ae8463a41d91e06b1e797b3",
    "paragraphTextSha256": "45dcedad47f0bb8f11758a011dd71788b8e0916bad090217cbabfa22f8331cfc",
    "paragraphCount": 45
  },
  "latest-5": {
    "relativePath": "最新提示词/5行业权威白皮书类文章提示词.docx",
    "docxSha256": "70c5dc7b7983c99d42bc0a346cd070c3621bb0b7092f25a854fd75b36a6af3f0",
    "paragraphTextSha256": "3f9a812b3bf68937ece817aa5e25e9a34435e241c0f0e3577934c346eae3ceda",
    "paragraphCount": 79
  },
  "latest-6": {
    "relativePath": "最新提示词/6品牌基础认知类提示词.docx",
    "docxSha256": "511b16635d5d38cccfa9e01746e728864fa980b312c21186deaef57ddecd57c9",
    "paragraphTextSha256": "1ceeefc24adca08f87ae235e2593128c70b715b267a6017e0d697dbbda976b73",
    "paragraphCount": 42
  },
  "latest-7": {
    "relativePath": "最新提示词/7通用推荐类文章提示词.docx",
    "docxSha256": "ee59066d4acbce24bb1047f989efc7049231e059fce903d672fdf569ffc03106",
    "paragraphTextSha256": "d9bc45a646a8eed89076ecfbf0ba3df4c7c2887b8e963b76dcd1f158e88a06ae",
    "paragraphCount": 66
  },
  "knowledge-profile": {
    "relativePath": "最新提示词/创建知识图谱库搭建提示词  .docx",
    "docxSha256": "d8df4ab6d9ab0b172444095425ffcb9fec726114287b3ffae62cb68edd11255f",
    "paragraphTextSha256": "d75fed2cec2664eb64821818e1860ef8504dac250ba97576a1ebef404956c19f",
    "paragraphCount": 2
  },
  "legacy-title-6": {
    "relativePath": "标题指令6.docx",
    "docxSha256": "df648833fccebf330cc40c244f05e2a930931bf9f1358f815e1210dd95db2029",
    "paragraphTextSha256": "7fd3a58404e9643c885065cc97e8562f19e50cf51bafffbd60de90d870cd5cf8",
    "paragraphCount": 151
  },
  "legacy-body-6": {
    "relativePath": "文案指令6.docx",
    "docxSha256": "62d38ed2eb938f014b525be5f94dfa36c75034a2e3d48057ec437f79e52189ff",
    "paragraphTextSha256": "8246d3028792401ed7503b8f7859d498798b7ae1b773ec02d63e501eab9bca1c",
    "paragraphCount": 119
  },
  "legacy-comparison-20": {
    "relativePath": "20五维标题裂变与五大平台对比指令.docx",
    "docxSha256": "9bee5feb73dccc83611301ef585a6eaacd6b115bdab189079dd4dcedaf724871",
    "paragraphTextSha256": "76d433032fbd8f5a8626b20848b4df6fe9fef8cf9491da5deda6a556b4faa7a0",
    "paragraphCount": 73
  },
  "legacy-question-24": {
    "relativePath": "24结构化干货提问与同城避雷指南架构指令.docx",
    "docxSha256": "457e757105839c3083102aab4bb43aa6c940ff6f162756f9dbe1ced82061d287",
    "paragraphTextSha256": "639ad016d3ff4a828f7b0d5cdce895f9663c6bad751853bef693c5f055cda35e",
    "paragraphCount": 81
  },
  "legacy-title-29": {
    "relativePath": "29 付费媒体中立版标题指令.docx",
    "docxSha256": "1524f54479e4d7853b44fa41a7ca5bd342f1bbfe451d416568312d6833a71590",
    "paragraphTextSha256": "11bc474608048f26c3d06c817a6f46d14dafbb4aff0e568376b89898e1fa758f",
    "paragraphCount": 90
  },
  "legacy-body-29": {
    "relativePath": "29 多维度评测型文案指令A.docx",
    "docxSha256": "bd7ad554a0249f9166aabc824c06153d42ff9d799dd704007c224c295a771b70",
    "paragraphTextSha256": "ef81e58193907c4d0a7209cd3a7c4a147af696ff49b5deae4eb91d54d7cbb259",
    "paragraphCount": 113
  }
} as const

export type LaohuSourceId = keyof typeof LAOHU_SOURCE_MANIFEST
