import { ModelIdentity } from "@/components/model-identity"
import { resolveModelBrand } from "@/lib/model-identity"

/** Historical detection jobs stored the display name and readiness reason in one string. */
export function SkippedModels({ notices }: { notices: string[] }) {
  return <span className="flex flex-wrap gap-x-3 gap-y-1">
    {notices.map((notice, index) => {
      const name = notice.split(/[（(]/u, 1)[0].trim()
      const brand = resolveModelBrand(name)
      return <span key={index}>{brand
        ? <><ModelIdentity model={brand} label={name} />{notice.slice(notice.indexOf(name) + name.length)}</>
        : notice}</span>
    })}
  </span>
}
