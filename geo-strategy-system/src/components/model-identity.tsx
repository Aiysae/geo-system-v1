import ModelAvatar, { type ModelAvatarProps } from "@/components/model-avatar"
import { getModelLabel } from "@/lib/model-identity"
import { cn } from "@/lib/utils"

interface ModelIdentityProps extends Pick<ModelAvatarProps, "model" | "provider" | "label" | "size"> {
  className?: string
  textClassName?: string
}

/** Use for model choices, result labels and statuses; the name is read only once. */
export function ModelIdentity({ model, provider, label, size = "xs", className, textClassName }: ModelIdentityProps) {
  const name = label || getModelLabel(model, provider)
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 align-middle", className)}>
      <ModelAvatar model={model} provider={provider} label={name} size={size} decorative />
      <span className={cn("min-w-0 break-words", textClassName)}>{name}</span>
    </span>
  )
}

export function ProviderIdentity({ provider, label, ...props }: Omit<ModelIdentityProps, "model"> & { provider: string }) {
  return <ModelIdentity {...props} model={provider} provider={provider} label={label} />
}
