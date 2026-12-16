// Native labels are data, never commands. Keep titles inside the submenu.
function label(text, max=34) {
  const chars=Array.from(String(text||'未命名会话').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' '))
  return (chars.slice(0,max).join('')+(chars.length>max?'…':'')).replaceAll('&','&&')
}

function age(timestamp,now) {
  const min=Math.floor((now-timestamp)/60000)
  if(!Number.isFinite(min)||timestamp<=0)return '—'
  return min<1?'刚刚':min<60?min+'m':min<1440?Math.floor(min/60)+'h':Math.floor(min/1440)+'d'
}

function panel({product,show,quit,tools,open,repos=[],running=0,desk,now=Date.now()}) {
  const rows=[{label:'打开 '+product,click:show}]
  const sessions=tools.find(t=>t.contributes?.provides==='session')
  if(sessions) {
    rows.push({type:'separator'})
    if(sessions.views) {
      rows.push({label:'会话 · 按项目',click:()=>open(sessions.id,'projects')},
        {label:'会话 · 最近更新',click:()=>open(sessions.id,'recent')})
    } else rows.push({label:'打开会话',click:()=>open(sessions.id)})
    const items=(sessions.preview||[]).slice(0,5)
    if(items.length)rows.push({label:'继续阅读',submenu:items.map(item=>({
      label:label(item.title)+'   ·   '+label(item.agent,18)+'   ·   '+age(item.updatedAt,now),
      click:()=>open(sessions.id,null,{agent:item.agent,id:item.id})
    }))})
  }
  if(desk){
    rows.push({type:'separator'})
    for(const tool of tools.filter(t=>t!==sessions && t.builtin)) {
      rows.push({label:label(tool.contributes?.label||tool.name),click:()=>open(tool.id)})
    }
    if(repos.length)rows.push({label:'同步状态 · 已开启 '+running+' / '+repos.length,submenu:repos})
    rows.push({type:'separator'},{label:'插件管理',click:()=>open('plugins')})
  }
  rows.push({label:'设置',click:()=>open('settings')},{type:'separator'},{label:'退出 '+product,click:quit})
  return rows
}
module.exports={panel}
