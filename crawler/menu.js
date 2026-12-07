const axios = require('axios')
const cheerio = require('cheerio')
const fs = require('fs').promises
const path = require('path')

const USAGE = '用法：node crawler/menu.js [起始天數偏移=-7] [結束天數偏移=7]'

const parseOffsetArg = (value, fallback, label) => {
	if (value === undefined) return fallback
	const parsed = Number(value)
	if (!Number.isInteger(parsed)) {
		console.error(`❌ ${label} 必須是整數（收到 "${value}"）`)
		console.error(USAGE)
		process.exit(1)
	}
	return parsed
}

const MENU_URL = 'http://elder.mcut.edu.tw/website1/showmenu.aspx'

// key 是 API JSON 的欄位，rt 是學校網站 showmenu.aspx 的參數
const RESTAURANTS = [
	{ key: 'menu_1', rt: 'st', name: '第一餐廳' },
	{ key: 'menu_2', rt: 'nd', name: '第二餐廳' }
]

const toDatePath = (date) => {
	const year = date.getFullYear()
	const month = (date.getMonth() + 1).toString().padStart(2, '0')
	const day = date.getDate().toString().padStart(2, '0')
	return `${year}/${month}/${day}`
}

// 廠商未上傳菜單時學校網站會導到 show_error.aspx（「目前無菜單資料」）。
// 沒跟隨轉址時拿到的是指向它的連結，跟隨轉址後拿到的是它本身的 form
const hasNoMenuNotice = ($) =>
	$('a[href="/website1/show_error.aspx"]').length > 0 ||
	$('form[action$="show_error.aspx"]').length > 0

const isNoMenuPage = (html) => hasNoMenuNotice(cheerio.load(html))

// datePath 是 YYYY/MM/DD；學校網站用 fooddate cookie 決定要看哪一天
const fetchMenuHtml = async (datePath, mealId, rt) => {
	const headers = {
		'Cookie': `fooddate=${datePath}`,
		'User-Agent': 'Mozilla/5.0 (Windows NT 10.0 Win64 x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36'
	}
	const response = await axios.get(`${MENU_URL}?rt=${rt}&ms=0${mealId}`, { headers, timeout: 15_000 })
	return response.data
}

const parseMenuHtml = (html) => {
	const $ = cheerio.load(html)

	if (hasNoMenuNotice($)) {
		return []
	}

	const menu = {}
	$('tr').each((index, element) => {
		if (index === 0) return

		const tds = $(element).find('td')
		const key = $(tds).eq(2).text().trim()
		const value = $(tds).eq(4).text().trim().replace(/\\/g, '')

		if (key && value) {
			if (menu[key]) {
				menu[key] += `、${value}`
			} else {
				menu[key] = value
			}
		}
	})
	
	const order = ['自助餐', '快餐', '燴飯', '麵食', '湯']
	// 沒列在 order 裡的類型排到最後（indexOf 回傳 -1，直接相減會讓未知類型跑到最前面）
	const rank = (type) => {
		const index = order.indexOf(type)
		return index === -1 ? order.length : index
	}

	const output = Object.entries(menu).map(([type, foods]) => ({
		type,
		foods
	})).sort((a, b) => rank(a.type) - rank(b.type))

	return output
}

const fetchAndProcessMeal = async (date, mealId) => {
	const datePath = toDatePath(new Date(date))

	try {
		const pages = await Promise.all(
			RESTAURANTS.map(({ rt }) => fetchMenuHtml(datePath, mealId, rt))
		)

		const saveData = Object.fromEntries(
			RESTAURANTS.map(({ key }, i) => [key, parseMenuHtml(pages[i])])
		)

		const outputDir = path.join(__dirname, '..', 'data', 'menu', datePath)
		await fs.mkdir(outputDir, { recursive: true })

		const filePath = path.join(outputDir, `${mealId}.json`)
		await fs.writeFile(filePath, JSON.stringify(saveData, null, 4))

		console.log(`✅ Successfully saved menu for mealId ${mealId} to ${filePath}`)

	} catch (error) {
		console.error(`❌ Failed to fetch menu for mealId ${mealId}:`, error.message)
	}
}

const crawler = async (date) => {
	for (let mealId = 1; mealId <= 3; mealId++) {
		await fetchAndProcessMeal(date, mealId)
	}
}

const run = async (start, end) => {
	for (let i = start; i < end; i++) {
		const nextDay = new Date()
		nextDay.setDate(nextDay.getDate() + i + 1)

		console.log(`\n📅 Starting process for date (${i}) : ${nextDay.toLocaleDateString()}`)
		await crawler(nextDay)
	}
}

if (require.main === module) {
	const args = process.argv.slice(2)
	const start = parseOffsetArg(args[0], -7, '起始天數偏移')
	const end = parseOffsetArg(args[1], 7, '結束天數偏移')

	run(start, end).catch((err) => {
		console.error(err)
		process.exitCode = 1
	})
}

module.exports = {
	RESTAURANTS,
	fetchMenuHtml,
	isNoMenuPage,
	parseMenuHtml,
	parseOffsetArg,
	toDatePath
}
