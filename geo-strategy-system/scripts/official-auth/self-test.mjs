import {spawnSync} from 'node:child_process'
import {readdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
const root=fileURLToPath(new URL('../..',import.meta.url)), tests=(sub,suffix)=>readdirSync(path.join(root,sub)).filter(f=>f.endsWith(suffix)).sort().map(f=>sub+'/'+f)
const suites=[
 ['官方授权存储、权限及回调',['--conditions=react-server','--import','tsx','--test','src/lib/publishing-official/official.test.ts','src/lib/publishing-official/wechat/wechat.test.ts','src/lib/publishing-official/douyin/dispatch.test.ts',...tests('scripts/official-auth','.test.mts')]],
 ['放量、迁移、指标及终验门槛',['--test',...tests('scripts/official-auth','.test.mjs')]],
 ['旧分发多账号与任务回归',['--test','integrations/local-publisher/tests/store.test.cjs','integrations/local-publisher/tests/stability.test.cjs']],
 ['Web 发布切换与健康回退',['--test',...tests('deploy/ecs','.test.cjs')]],
 ['账号与旧版桌面更新真实浏览器组件',['--test','src/components/publishing/__tests__/official-account-ui.test.cjs','src/components/desktop/__tests__/legacy-update.test.cjs']],
 ['桌面更新与安全',['--test',...tests('desktop/tests','.test.cjs')]],
]
for(const [label,args] of suites){
 console.log('\n## '+label)
 const res=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit'})
 if(res.status!==0){console.error(label+'未通过');process.exit(res.status||1)}
}
console.log('\n本地验收通过；不代表平台实号、正式签名或生产验收。')
