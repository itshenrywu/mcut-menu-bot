const test = require('node:test')
const assert = require('node:assert')

const { runHealthcheck } = require('../healthcheck')

const DATES = ['2026/12/07', '2026/12/08']
const silent = () => {}

const menu = (type) => [{ type, foods: '測試菜色' }]

// fetchApi 的假資料：key 是 `${datePath}/${mealId}`，沒列到的時段兩間餐廳都是空陣列
const fakeApi = (entries) => async (datePath, mealId) =>
	entries[`${datePath}/${mealId}`] || { data: { menu_1: [], menu_2: [] } }

// checkSite 的假資料：記錄被呼叫的時段，回傳 responder 的結果
const fakeSite = (responder) => {
	const calls = []
	const checkSite = async (datePath, mealId, rt) => {
		calls.push(`${rt} ${datePath}/${mealId}`)
		return responder(datePath, mealId, rt)
	}
	return { checkSite, calls }
}

test('兩間餐廳在 API 都有菜單時直接通過，不去學校網站', async () => {
	const site = fakeSite(() => { throw new Error('不該被呼叫') })
	const result = await runHealthcheck({
		datePaths: DATES,
		fetchApi: fakeApi({
			'2026/12/07/1': { data: { menu_1: menu('主食'), menu_2: [] } },
			'2026/12/08/2': { data: { menu_1: [], menu_2: menu('自助餐') } }
		}),
		checkSite: site.checkSite,
		log: silent
	})

	assert.deepStrictEqual(result, { ok: true, errors: [], warnings: [] })
	assert.deepStrictEqual(site.calls, [])
})

test('第二餐廳在 API 和學校網站都沒有菜單時通過，但留 warning', async () => {
	const site = fakeSite(() => ({ status: 'no-menu' }))
	const result = await runHealthcheck({
		datePaths: DATES,
		fetchApi: fakeApi({
			'2026/12/07/2': { data: { menu_1: menu('自助餐'), menu_2: [] } }
		}),
		checkSite: site.checkSite,
		log: silent
	})

	assert.strictEqual(result.ok, true)
	assert.deepStrictEqual(result.errors, [])
	assert.strictEqual(result.warnings.length, 1)
	assert.match(result.warnings[0], /第二餐廳在 2026\/12\/07 ~ 2026\/12\/08/)
	// 只比對第二餐廳，6 個時段都要確認過
	assert.strictEqual(site.calls.length, 6)
	assert.ok(site.calls.every((call) => call.startsWith('nd ')))
})

test('學校網站有菜色但 API 沒有時不通過，並指出是哪一餐', async () => {
	const site = fakeSite((datePath, mealId) =>
		datePath === '2026/12/08' && mealId === 2 ? { status: 'menu', count: 5 } : { status: 'no-menu' }
	)
	const result = await runHealthcheck({
		datePaths: DATES,
		fetchApi: fakeApi({
			'2026/12/07/1': { data: { menu_1: menu('主食'), menu_2: [] } },
			'2026/12/08/2': { reason: '找不到檔案（404）' }
		}),
		checkSite: site.checkSite,
		log: silent
	})

	assert.strictEqual(result.ok, false)
	assert.deepStrictEqual(result.errors, [
		'第二餐廳 2026/12/08 中餐：學校網站有 5 類菜色，但 API 找不到檔案（404），爬蟲可能壞了'
	])
	// 找到問題就停，不再檢查後面的時段
	assert.strictEqual(site.calls[site.calls.length - 1], 'nd 2026/12/08/2')
})

test('學校網站頁面解析不出菜色也不是無菜單頁時不通過', async () => {
	const site = fakeSite(() => ({ status: 'unparseable' }))
	const result = await runHealthcheck({
		datePaths: DATES,
		fetchApi: fakeApi({
			'2026/12/07/1': { data: { menu_1: [], menu_2: menu('主食') } }
		}),
		checkSite: site.checkSite,
		log: silent
	})

	assert.strictEqual(result.ok, false)
	assert.match(result.errors[0], /^第一餐廳 2026\/12\/07 早餐：.*網站版面可能改了/)
})

test('學校網站連不上時不通過，兩間餐廳都沒菜單就各報一次', async () => {
	const site = fakeSite(() => { throw new Error('timeout of 15000ms exceeded') })
	const result = await runHealthcheck({
		datePaths: DATES,
		fetchApi: fakeApi({}),
		checkSite: site.checkSite,
		log: silent
	})

	assert.strictEqual(result.ok, false)
	assert.strictEqual(result.errors.length, 2)
	assert.match(result.errors[0], /無法連到學校網站比對第一餐廳（timeout of 15000ms exceeded）/)
	assert.match(result.errors[1], /無法連到學校網站比對第二餐廳/)
	// 每間餐廳第一次連不上就停
	assert.deepStrictEqual(site.calls, ['st 2026/12/07/1', 'nd 2026/12/07/1'])
})
