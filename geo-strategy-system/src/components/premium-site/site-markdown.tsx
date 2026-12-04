import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import styles from "./site-presentation.module.css"

/** React Markdown escapes raw HTML and rejects unsafe link protocols by default. */
export function SiteMarkdown({ children, className = "" }: { children: string; className?: string }) {
  return <div className={`${styles.prose} ${className}`}>
    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{
      h1: ({ children }) => <h2>{children}</h2>,
      a: ({ href, children }) => <a href={href} {...(/^https?:\/\//i.test(href ?? "") ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{children}</a>,
      table: ({ children }) => <div className={styles.tableScroll}><table>{children}</table></div>,
    }}>{children}</ReactMarkdown>
  </div>
}
