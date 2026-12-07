// 這是「爬蟲還活著嗎」的存活檢查，不是完整性檢查：
// 未來 7 天 x 3 餐共 21 個檔案中，每間餐廳只要有一個有效菜單就算通過，
// 因為假日、廠商未上傳等原因本來就會有很多天沒有菜單。
//
// 某間餐廳在 API 裡 7 天都沒有菜單時，改去學校網站比對同樣的日期和餐別：
// - 網站也都是「目前無菜單資料」→ 廠商沒上傳，通過但留 warning
// - 網站有菜色但 API 沒有 → 爬蟲壞了，不通過
// - 網站頁面既不是無菜單頁也解析不出菜色 → 網站版面可能改了，不通過
// - 學校網站連不上 → 無法判斷，不通過
//
// 逐檔的 [-] 只是診斷用的過程記錄，單獨一筆並不代表有問題。
const { RESTAURANTS, fetchMenuHtml, isNoMenuPage, parseMenuHtml, toDatePath } = require('./crawler/menu')

const API_BASE = process.env.MENU_API_BASE || 'https://mcut-menu-api.henrywu.tw'

const MEALS = [
	{ id: 1, name: '早餐' },
	{ id: 2, name: '中餐' },
	{ id: 3, name: '晚餐' }
]

// 回傳 { data } 或 { reason }，reason 用在訊息裡說明 API 那邊是什麼狀況
const fetchApiMenu = async (datePath, mealId) => {
	try {
		const response = await fetch(`${API_BASE}/${datePath}/${mealId}.json`, { signal: AbortSignal.timeout(10_000) })
		if (response.status === 404) return { reason: '找不到檔案（404）' }
		if (!response.ok) return { reason: `回應 HTTP ${response.status}` }

		try {
			return { data: JSON.parse(await response.text()) }
		} catch (parseError) {
			return { reason: '不是合法的 JSON' }
		}
	} catch (error) {
		return { reason: `請求失敗（${error.message}）` }
	}
}

// 回傳 { status: 'menu' | 'no-menu' | 'unparseable', count? }；連不上時直接丟出錯誤
const checkSiteMenu = async (datePath, mealId, rt) => {
	const html = await fetchMenuHtml(datePath, mealId, rt)
	if (isNoMenuPage(html)) return { status: 'no-menu' }

	const menu = parseMenuHtml(html)
	if (menu.length > 0) return { status: 'menu', count: menu.length }
	return { status: 'unparseable' }
}

const hasItems = (data, key) => Boolean(data) && Array.isArray(data[key]) && data[key].length > 0

// 依序檢查某間餐廳 API 沒資料的時段，遇到第一個能下結論的問題就停
const compareWithSite = async (restaurant, slots, checkSite, log) => {
	for (const { datePath, meal, apiReason } of slots) {
		const label = `${restaurant.name} ${datePath} ${meal.name}`
		let result
		try {
			result = await checkSite(datePath, meal.id, restaurant.rt)
		} catch (error) {
			return { error: `無法連到學校網站比對${restaurant.name}（${error.message}），API 在 ${slots[0].datePath} ~ ${slots[slots.length - 1].datePath} 都沒有${restaurant.name}的菜單` }
		}

		if (result.status === 'menu') {
			return { error: `${label}：學校網站有 ${result.count} 類菜色，但 API ${apiReason}，爬蟲可能壞了` }
		}
		if (result.status === 'unparseable') {
			return { error: `${label}：學校網站的頁面不是「目前無菜單資料」，但也解析不出菜色，網站版面可能改了` }
		}
		log(`[-] ${label}：學校網站也沒有菜單`)
	}

	return { warning: `${restaurant.name}在 ${slots[0].datePath} ~ ${slots[slots.length - 1].datePath} 的 API 和學校網站上都沒有菜單，應是廠商尚未上傳` }
}

const runHealthcheck = async ({ datePaths, fetchApi = fetchApiMenu, checkSite = checkSiteMenu, log = console.log }) => {
	const found = new Set()
	// 每間餐廳在 API 裡沒資料的時段，之後拿去跟學校網站比對
	const missing = new Map(RESTAURANTS.map(({ key }) => [key, []]))

	apiLoop:
	for (const datePath of datePaths) {
		for (const meal of MEALS) {
			const { data, reason } = await fetchApi(datePath, meal.id)

			for (const restaurant of RESTAURANTS) {
				if (found.has(restaurant.key)) continue

				if (hasItems(data, restaurant.key)) {
					found.add(restaurant.key)
					log(`[+] ${datePath}/${meal.id}.json: ${restaurant.name}有菜單`)
				} else {
					const apiReason = reason || '是空陣列'
					missing.get(restaurant.key).push({ datePath, meal, apiReason })
					log(`[-] ${datePath}/${meal.id}.json: ${restaurant.name} ${apiReason}`)
				}
			}

			if (found.size === RESTAURANTS.length) break apiLoop
		}
	}

	const errors = []
	const warnings = []

	for (const restaurant of RESTAURANTS) {
		if (found.has(restaurant.key)) continue

		log(`\n${restaurant.name}在 API 裡 7 天都沒有菜單，改去學校網站比對...`)
		const { error, warning } = await compareWithSite(restaurant, missing.get(restaurant.key), checkSite, log)
		if (error) errors.push(error)
		if (warning) warnings.push(warning)
	}

	return { ok: errors.length === 0, errors, warnings }
}

// 在 GitHub Actions 裡輸出成 annotation，run 的摘要頁就看得到，不用翻 log
const annotate = (level, message) => {
	if (process.env.GITHUB_ACTIONS === 'true') {
		console.log(`::${level} title=Healthcheck::${message}`)
	} else {
		console.log(`${level === 'error' ? '❌' : '⚠️'} ${message}`)
	}
}

const main = async () => {
	const datePaths = []
	for (let i = 1; i <= 7; i++) {
		const targetDate = new Date()
		targetDate.setDate(targetDate.getDate() + i)
		datePaths.push(toDatePath(targetDate))
	}

	console.log(`Checking ${datePaths[0]} ~ ${datePaths[datePaths.length - 1]}`)
	console.log('(Each restaurant passes as soon as one valid menu is found)\n')

	const { ok, errors, warnings } = await runHealthcheck({ datePaths })

	console.log('')
	warnings.forEach((message) => annotate('warning', message))
	errors.forEach((message) => annotate('error', message))

	if (ok) {
		console.log('✅ Crawler is alive')
	} else {
		process.exitCode = 1
	}
}

if (require.main === module) {
	main().catch((err) => {
		console.error('Unexpected error occurred during script execution:', err)
		process.exit(1)
	})
}

module.exports = { runHealthcheck, checkSiteMenu, MEALS }
