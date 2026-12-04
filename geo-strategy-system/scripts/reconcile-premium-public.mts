import { parseArgs } from "node:util"
import { createRequire } from "node:module"
import type { AuthUser } from "../src/lib/auth"

// Run with node --conditions=react-server --import tsx on the trusted service host.
// PREMIUM_OPERATOR_SESSION is the current administrator's session cookie value.
const help = `用法：reconcile-premium-public.mts --owner OWNER --brand CLIENT [--operation UUID]
默认仅查询。核实原执行已停止，且供应商和本地均无可交付答复后，添加 --operation UUID --release-undelivered --reason 核对理由。
通过环境变量 PREMIUM_OPERATOR_SESSION 提供当前管理员会话。`

async function main() {
  const { values } = parseArgs({ options: {
    owner: { type: "string" }, brand: { type: "string" }, operation: { type: "string" },
    "release-undelivered": { type: "boolean" }, reason: { type: "string" }, help: { type: "boolean" },
  } })
  if (values.help) { console.log(help); return }
  if (!values.owner?.trim() || !values.brand?.trim() || (values.operation
    && !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(values.operation))) throw new Error(help)
  if (values["release-undelivered"] ? !values.operation || !values.reason?.trim() : values.reason !== undefined) throw new Error(help)
  // App TS is CommonJS in this package; --import tsx installs its require hook.
  const load = createRequire(import.meta.url)
  const { isAdminUser }: typeof import("../src/lib/admin") = load("../src/lib/admin")
  const { getSession }: typeof import("../src/lib/auth") = load("../src/lib/auth")
  const { kv, closeKvConnection }: typeof import("../src/lib/kv") = load("../src/lib/kv")
  const { paymentStorePool }: typeof import("../src/lib/payment-store") = load("../src/lib/payment-store")
  const reconciliation: typeof import("../src/lib/premium-public/reconciliation") = load("../src/lib/premium-public/reconciliation")
  try {
    // getCurrentUser relies on a Next request. On the host still enforce the
    // signed session, expiry, current auth generation, account status and role.
    const session = await getSession(process.env.PREMIUM_OPERATOR_SESSION)
    const operator = session ? await kv.get<AuthUser>("auth:users:" + session.userId) : null
    if (!session || !operator || operator.status !== "active" || (session.authVersion ?? 0) !== (operator.authVersion ?? 0)
      || !isAdminUser(operator)) throw new Error("此操作需要有效的势途管理员会话。")
    const scope = { ownerUserId: values.owner, clientId: values.brand }
    const result = values["release-undelivered"]
      ? await reconciliation.releaseReviewedPublicOperation({
        scope, operationId: values.operation!, reason: values.reason!, operatorUserId: operator.id,
      })
      : await reconciliation.inspectPublicOperations(scope, values.operation)
    console.log(JSON.stringify(result, null, 2))
  } finally {
    await Promise.all([closeKvConnection(), process.env.DATABASE_URL ? paymentStorePool().end() : undefined])
  }
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : "核对失败。")
  process.exitCode = 1
}
