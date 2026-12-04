"use client"

import { useState, type MouseEvent, type ReactNode } from "react"
import { ArrowDown, ArrowRight, ArrowUpRight, Building2, ChevronDown, MapPin } from "lucide-react"
import type { SiteImage, SiteLayout } from "@/lib/premium-site/types"
import { pageKindLabels, siteChatEnabled, siteFaqEntries, siteNewsEnabled, siteOfficialUrl, sitePageHref, siteTextExcerpt, visibleSitePages, type PresentationPage } from "./site-content"
import { SiteMarkdown } from "./site-markdown"
import styles from "./site-presentation.module.css"

type Article = { id: string; title: string; body: string; publishedAt?: string }
type Props = {
  layout: SiteLayout
  displayName: string
  contact: string
  articles?: Article[]
  base?: string
  imageBase?: string
  imageQuery?: string
  page?: number
  preview?: boolean
  activePageSlug?: string | null
  pageLinks?: Record<string, string>
  onPreviewPageChange?: (slug: string | null) => void
  article?: Article
  chatContent?: ReactNode
  salesContent?: ReactNode
  children?: ReactNode
}

function SectionHeading({ label, eyebrow, children }: { label: string; eyebrow?: string; children?: ReactNode }) {
  return <div className={styles.sectionHeading}>
    <div>{eyebrow && <p className={styles.eyebrow}>{eyebrow}</p>}<h2>{label}</h2></div>
    {children}
  </div>
}

function SitePicture({ image, src, className, eager = false }: { image?: SiteImage; src: string; className: string; eager?: boolean }) {
  if (!image || !src) return null
  // Protected draft images need the viewer's session; use the same image URL in preview and after publication.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={className} src={src} alt={image.alt} loading={eager ? "eager" : "lazy"} decoding="async" />
}

function PageCards({ items, compact = false, getHref, getImageUrl, onNavigate }: {
  items: PresentationPage[]
  compact?: boolean
  getHref: (page: PresentationPage) => string
  getImageUrl: (image?: SiteImage) => string
  onNavigate: (event: MouseEvent<HTMLAnchorElement>, slug: string) => void
}) {
  return <div className={`${styles.cardGrid} ${compact ? styles.compactGrid : ""}`}>
    {items.map(item => <a className={styles.pageCard} href={getHref(item)} key={item.slug} onClick={event => onNavigate(event, item.slug)}>
      <SitePicture image={item.image} src={getImageUrl(item.image)} className={styles.cardImage} />
      <span className={styles.cardKind}>{pageKindLabels[item.kind || "service"]}</span>
      <h3>{item.title}</h3>
      <p>{siteTextExcerpt(item.description || item.body, 120)}</p>
      <span className={styles.cardLink}>查看详情 <ArrowUpRight size={17} aria-hidden="true" /></span>
    </a>)}
  </div>
}

/** Draft preview and published pages share the exact same responsive presentation. */
export function SitePresentation({ layout, displayName, contact, articles = [], base = "", imageBase = "", imageQuery = "", page = 1,
  preview = false, activePageSlug, pageLinks = {}, onPreviewPageChange, article, chatContent, salesContent, children }: Props) {
  const [previewSlug, setPreviewSlug] = useState<string | null>(null)
  const pages = visibleSitePages(layout)
  const selectedSlug = activePageSlug !== undefined ? activePageSlug : preview ? previewSlug : null
  const currentPage = pages.find(item => item.slug === selectedSlug)
  const isDetail = Boolean(currentPage || article)
  const nav = layout.nav.filter(item => item.visible && (item.key !== "news" || siteNewsEnabled(layout)))
  const chat = siteChatEnabled(layout), officialUrl = siteOfficialUrl(layout.officialUrl)
  const totalArticlePages = Math.max(1, Math.ceil(articles.length / 10))
  const anchor = (key: string) => (preview ? "preview-" : "") + key
  const sectionHref = (key: string) => `${isDetail && !preview ? base || "/" : ""}#${anchor(key)}`
  const pageHref = (item: PresentationPage) => preview ? `#preview-page-${item.slug}` : pageLinks[item.slug] || sitePageHref(base, item.slug)
  const navigatePreview = (event: MouseEvent<HTMLAnchorElement>, slug: string | null, section?: string) => {
    if (!preview) return
    event.preventDefault()
    const root = event.currentTarget.closest<HTMLDivElement>("[data-site-theme]")
    setPreviewSlug(slug)
    onPreviewPageChange?.(slug)
    requestAnimationFrame(() => {
      if (section) root?.querySelector<HTMLElement>(`[id="${anchor(section)}"]`)?.scrollIntoView({ block: "nearest" })
      else root?.parentElement?.scrollTo({ top: 0 })
    })
  }
  const kindPages = (kind: PresentationPage["kind"]) => pages.filter(item => item.kind === kind)
  const servicePages = kindPages("service"), casePages = kindPages("case"), faqPages = kindPages("faq")
  const cityPages = kindPages("city"), referencePages = kindPages("third-party")
  const extraNav = [
    ...(faqPages.length ? [{ key: "faq", label: "常见问题" }] : []),
    ...(cityPages.length ? [{ key: "cities", label: "城市服务" }] : []),
    ...(referencePages.length ? [{ key: "references", label: "行业参考" }] : []),
  ]
  const directoryPages = [...servicePages, ...casePages, ...kindPages("about"), ...faqPages].slice(0, 4)
  const visibleLabel = (key: string, fallback: string) => nav.find(item => item.key === key)?.label || fallback
  const currentTitle = currentPage?.title || article?.title || displayName
  const currentKindLabel = currentPage ? pageKindLabels[currentPage.kind || "service"] : "企业资讯"
  const siblings = currentPage ? pages.filter(item => item.kind === currentPage.kind && item.slug !== currentPage.slug) : servicePages
  const homeHref = preview ? "#preview-home" : base || "/"
  const imageUrl = (image?: SiteImage) => image && imageBase ? `${imageBase}/${image.assetId}${imageQuery}` : ""

  return <div className={`${styles.site} ${styles[layout.theme]}`} data-site-theme={layout.theme}>
    <header className={styles.header}>
      <div className={styles.headerInner}>
        <a className={styles.brand} href={homeHref} onClick={event => navigatePreview(event, null)}>
          <span className={styles.brandMark} aria-hidden="true">{layout.images?.logo && imageBase
            ? <SitePicture image={layout.images.logo} src={imageUrl(layout.images.logo)} className={styles.logoImage} eager />
            : <Building2 size={23} strokeWidth={1.4} />}</span>
          <span><strong>{displayName}</strong><small>产品 · 服务 · 合作</small></span>
        </a>
        <a className={styles.headerContact} href={sectionHref("contact")} onClick={event => navigatePreview(event, null, "contact")}>联系企业 <ArrowUpRight size={15} aria-hidden="true" /></a>
      </div>
      <nav className={styles.nav} aria-label={preview ? "官网预览导航" : "官网导航"}>
        <div>{[...nav, ...extraNav].map(item => <a key={item.key} href={item.key === "home" ? homeHref : sectionHref(item.key)}
          aria-current={item.key === "home" && !isDetail ? "page" : undefined}
          onClick={event => navigatePreview(event, null, item.key === "home" ? undefined : item.key)}>{item.label}</a>)}</div>
      </nav>
    </header>

    {isDetail ? <>
      <section className={styles.detailHero}>
        <div className={styles.wrap}>
          <nav aria-label="面包屑" className={styles.breadcrumb}><a href={homeHref} onClick={event => navigatePreview(event, null)}>首页</a><span aria-hidden="true">/</span><span>{currentKindLabel}</span></nav>
          <p className={styles.eyebrow}>{currentKindLabel}</p>
          <h1>{currentTitle}</h1>
          {currentPage?.description && <p className={styles.detailDescription}>{currentPage.description}</p>}
          {article?.publishedAt && <p className={styles.articleMeta}>{displayName} · <time dateTime={article.publishedAt}>{new Date(article.publishedAt).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" })}</time></p>}
        </div>
      </section>
      <div className={`${styles.wrap} ${styles.detailGrid}`}>
        <article className={styles.articleBody}>
          <SitePicture image={currentPage?.image} src={imageUrl(currentPage?.image)} className={styles.detailImage} eager />
          {currentPage?.kind === "third-party" && <p className={styles.referenceNote}>本页为企业整理的行业参考内容，涉及外部信息时请结合文内来源核验。</p>}
          <SiteMarkdown>{currentPage?.body || article?.body || ""}</SiteMarkdown>
          <a className={styles.backLink} href={homeHref} onClick={event => navigatePreview(event, null)}>← 返回首页</a>
        </article>
        <aside className={styles.detailAside} aria-label="相关内容">
          <div className={styles.asidePanel}>
            <p className={styles.eyebrow}>继续了解</p><h2>{currentKindLabel}</h2>
            {siblings.length ? <ul>{siblings.map(item => <li key={item.slug}><a href={pageHref(item)} onClick={event => navigatePreview(event, item.slug)}>{item.title}<ArrowUpRight size={15} aria-hidden="true" /></a></li>)}</ul> : <p>{siteTextExcerpt(layout.intro, 110)}</p>}
          </div>
          <div className={styles.asideContact}><h2>需要进一步沟通？</h2><p>{contact || "欢迎了解我们的产品与服务。"}</p><a href={sectionHref(chat ? "consult" : "contact")} onClick={event => navigatePreview(event, null, chat ? "consult" : "contact")}>{chat ? "咨询企业客服" : "联系我们"}<ArrowRight size={15} aria-hidden="true" /></a></div>
        </aside>
      </div>
    </> : <>
      <section id={anchor("home")} className={styles.hero}>
        <div className={`${styles.wrap} ${styles.heroGrid}`}>
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}>{visibleLabel("products", "产品与服务")} · {visibleLabel("cases", "项目与实践")}</p>
            <h1>{displayName}</h1>
            {layout.intro && <div className={styles.heroIntro}><SiteMarkdown>{layout.intro}</SiteMarkdown></div>}
            <div className={styles.actions}>
              {nav.some(item => item.key === "products") && <a className={styles.buttonLight} href={sectionHref("products")} onClick={event => navigatePreview(event, null, "products")}>了解产品与服务 <ArrowDown size={16} aria-hidden="true" /></a>}
              <a className={styles.buttonGhost} href={sectionHref("contact")} onClick={event => navigatePreview(event, null, "contact")}>{layout.sales ? layout.salesLabel : "联系我们"}<ArrowUpRight size={16} aria-hidden="true" /></a>
            </div>
          </div>
          {layout.images?.hero && imageBase ? <figure className={styles.heroVisual}>
            <SitePicture image={layout.images.hero} src={imageUrl(layout.images.hero)} className={styles.heroImage} eager />
          </figure> : <aside className={styles.heroDirectory} aria-label="网站内容速览">
            <div className={styles.directoryHeading}><span>从这里了解我们</span><ArrowUpRight size={20} aria-hidden="true" /></div>
            {directoryPages.length ? directoryPages.map(item => <a key={item.slug} href={pageHref(item)} onClick={event => navigatePreview(event, item.slug)}>
              <small>{pageKindLabels[item.kind || "service"]}</small><span>{item.title}</span><ArrowUpRight size={16} aria-hidden="true" />
            </a>) : nav.filter(item => !["home", "contact", "news"].includes(item.key)).slice(0, 3).map(item => <a key={item.key} href={sectionHref(item.key)} onClick={event => navigatePreview(event, null, item.key)}><small>{displayName}</small><span>{item.label}</span><ArrowUpRight size={16} aria-hidden="true" /></a>)}
            <div className={styles.directoryFoot}>了解业务内容，找到适合的合作方式。</div>
          </aside>}
        </div>
      </section>

      <div className={styles.wrap}>
        {nav.filter(item => item.key !== "home" && item.key !== "contact").map(item => {
          const contentPages = item.key === "products" ? servicePages : item.key === "cases" ? casePages : item.key === "about" ? kindPages("about") : []
          const copy = item.key === "news" ? "" : layout[item.key as "products" | "cases" | "about"]
          const sectionImage = layout.images?.[item.key as "products" | "cases" | "about"]
          return <section key={item.key} id={anchor(item.key)} className={`${styles.section} ${item.key === "about" ? styles.aboutSection : ""}`}>
            <SectionHeading label={item.label} eyebrow={item.key === "products" ? "我们提供什么" : item.key === "cases" ? "项目与实践" : item.key === "about" ? "认识我们" : "观点与动态"}>
              {item.key === "news" && <span className={styles.sectionNote}>企业公开发布的资讯与解答</span>}
            </SectionHeading>
            {item.key === "news" ? <>
              {articles.length ? <div className={styles.newsList}>{articles.slice((page - 1) * 10, page * 10).map(a => <article key={a.id}>
                <span className={styles.newsDate}>{a.publishedAt ? new Date(a.publishedAt).toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" }) : "企业资讯"}</span>
                <div><h3>{preview ? a.title : <a href={`${base}/articles/${a.id}`}>{a.title}</a>}</h3><p>{siteTextExcerpt(a.body, 110)}</p></div>
                {!preview && <a className={styles.newsArrow} href={`${base}/articles/${a.id}`} aria-label={`阅读：${a.title}`}><ArrowUpRight size={21} aria-hidden="true" /></a>}
              </article>)}</div> : <p className={styles.emptyNews}>企业资讯将持续更新，欢迎关注。</p>}
              {totalArticlePages > 1 && <nav aria-label="资讯分页" className={styles.pagination}>
                {!preview && page > 1 && <a href={`${base || "/"}?p=${page - 1}#news`}>上一页</a>}
                <span>{page} / {totalArticlePages}</span>
                {!preview && page < totalArticlePages && <a href={`${base || "/"}?p=${page + 1}#news`}>下一页</a>}
              </nav>}
            </> : <>
              <SitePicture image={sectionImage} src={imageUrl(sectionImage)} className={styles.sectionImage} />
              {(copy || !contentPages.length) && <div className={contentPages.length ? styles.sectionLead : ""}><SiteMarkdown>{copy || "欢迎联系企业工作人员了解详情。"}</SiteMarkdown></div>}
              {contentPages.length > 0 && <PageCards items={contentPages} getHref={pageHref} getImageUrl={imageUrl} onNavigate={navigatePreview} />}
            </>}
          </section>
        })}

        {faqPages.length > 0 && <section id={anchor("faq")} className={`${styles.section} ${styles.faqSection}`}>
          <SectionHeading label="常见问题" eyebrow="合作前，先了解" />
          <div className={styles.faqList}>{faqPages.map(item => {
            const entries = siteFaqEntries(item.body)
            return <div key={item.slug}>
              {(entries.length ? entries : [{ question: item.title, answer: item.body }]).map((entry, index) => <details key={index} className={styles.faq}>
                <summary>{entry.question}<ChevronDown size={18} aria-hidden="true" /></summary><SiteMarkdown>{entry.answer}</SiteMarkdown>
              </details>)}
              <a className={styles.faqPageLink} href={pageHref(item)} onClick={event => navigatePreview(event, item.slug)}>查看{item.title} <ArrowUpRight size={14} aria-hidden="true" /></a>
            </div>
          })}</div>
        </section>}

        {cityPages.length > 0 && <section id={anchor("cities")} className={styles.section}>
          <SectionHeading label="城市服务" eyebrow="了解当地服务内容"><MapPin size={24} aria-hidden="true" /></SectionHeading>
          <div className={styles.cityGrid}>{cityPages.map(item => <a key={item.slug} href={pageHref(item)} onClick={event => navigatePreview(event, item.slug)}><MapPin size={16} aria-hidden="true" /><span>{item.title}</span><ArrowUpRight size={16} aria-hidden="true" /></a>)}</div>
        </section>}

        {referencePages.length > 0 && <section id={anchor("references")} className={styles.section}>
          <SectionHeading label="行业参考" eyebrow="专题与选型指南"><span className={styles.sectionNote}>企业整理的行业资料与参考信息</span></SectionHeading>
          <PageCards items={referencePages} getHref={pageHref} getImageUrl={imageUrl} onNavigate={navigatePreview} compact />
        </section>}

        {pages.some(item => !item.kind) && <section className={styles.section}><SectionHeading label="了解更多" /><PageCards items={pages.filter(item => !item.kind)} getHref={pageHref} getImageUrl={imageUrl} onNavigate={navigatePreview} /></section>}
      </div>
    </>}

    <div className={styles.wrap}>
      <section id={anchor("contact")} className={styles.contactBand}>
        <div><p className={styles.eyebrow}>联系我们</p><h2>让下一次合作，<br />从充分了解开始。</h2></div>
        <div className={styles.contactDetails}>
          {contact ? <SiteMarkdown>{contact}</SiteMarkdown> : <p>欢迎通过网站咨询产品与服务。</p>}
          <div className={styles.actions}>
            {chat && <a className={styles.buttonLight} href={sectionHref("consult")} onClick={event => navigatePreview(event, null, "consult")}>在线咨询 <ArrowUpRight size={16} aria-hidden="true" /></a>}
            {layout.sales && <a className={styles.buttonGhost} href={sectionHref("sales")} onClick={event => navigatePreview(event, null, "sales")}>{layout.salesLabel} <ArrowRight size={16} aria-hidden="true" /></a>}
            {officialUrl && <a className={styles.textLink} href={officialUrl} target="_blank" rel="noopener noreferrer">访问企业官网 <ArrowUpRight size={15} aria-hidden="true" /></a>}
          </div>
        </div>
      </section>
      {chat && <section id={anchor("consult")} className={styles.consult}>
        <div><p className={styles.eyebrow}>在线咨询</p><h2>想了解更多？</h2><p>可以咨询本企业的产品、服务与合作事项。</p></div>
        <div className={styles.consultForm}>{preview ? <div className={styles.previewForm}>
          <label>咨询问题<textarea disabled placeholder="输入想了解的问题" rows={3} /></label>
          <button type="button" disabled>预览中 · 暂不发送</button><p>人工联系方式：{contact || "待填写"}</p>
        </div> : chatContent}</div>
      </section>}
      {layout.sales && <div className={styles.salesWrap}>{preview ? <details id={anchor("sales")} className={styles.previewSales}>
        <summary>{layout.salesLabel}</summary><div className={styles.previewForm}><label>联系方式<input disabled placeholder="电话、微信或邮箱" /></label><label>想咨询的产品或服务<textarea disabled rows={3} /></label><p>预览不提交联系信息。</p></div>
      </details> : salesContent}</div>}
      {children}
      <footer className={styles.footer}>
        <div><strong>{displayName}</strong><p>{[nav.find(item => item.key === "products")?.label, siteNewsEnabled(layout) ? visibleLabel("news", "企业资讯") : "", "联系合作"].filter(Boolean).join(" · ")}</p></div>
        <div className={styles.footerLinks}>
          <a href={homeHref} onClick={event => navigatePreview(event, null)}>返回首页</a>
          {officialUrl && <a href={officialUrl} target="_blank" rel="noopener noreferrer">企业官网 <ArrowUpRight size={12} aria-hidden="true" /></a>}
          {preview ? <span>草稿预览 · 尚未发布</span> : <a href={`${base}/sitemap.xml`}>站点地图</a>}
        </div>
      </footer>
    </div>
  </div>
}
