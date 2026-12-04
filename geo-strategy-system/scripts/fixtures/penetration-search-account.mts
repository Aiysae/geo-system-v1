/** Seed disposable test stores for the verified DeepSeek search leg; never call a provider. */
export async function seedPenetrationSearchAccount(actor:string, concurrency=16) {
  const {saveAiCredential,updateAiCredentialHealth,setAiCredentialEnabled}=await import("../../src/lib/ai-credential-store")
  const a=await saveAiCredential({
    vendor:"deepseek",name:"测试用 DeepSeek 检索",accountLabel:"Synthetic fixture; no live key",apiKey:"fixture-search-only",
    baseUrl:"https://api.deepseek.com",chatPath:"/v1/chat/completions",enabled:false,
    maxConcurrency:concurrency,quotaGroupMaxConcurrency:concurrency,
    declaredCapabilities:["chat"],allowedModules:["penetration"],allowedModels:["deepseek-v4-flash"],
  },actor)
  await updateAiCredentialHealth(a.id,{status:"healthy",verifiedCapabilities:["chat"]})
  await setAiCredentialEnabled(a.id,true,actor)
}
