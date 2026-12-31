// Read-only car search. Drom receives structured price, year and catalog
// filters. No input text or page-provided navigation target becomes a URL.
const site = 'auto.drom.ru'
const origin = 'https://' + site + '/'
const listing = /^https:\/\/auto\.drom\.ru\/([a-z0-9_-]{1,60})\/([a-z0-9_-]{1,50})\/([a-z0-9_-]{1,60})\/([1-9]\d{4,14})\.html$/

// Catalog paths differ from display names. An unknown constraint must
// never silently turn a filtered request into a countrywide search.
const cities = new Map()
const catalog = new Map()
function register(index, rows) {
  for (const line of rows) {
    const [canonical, ...aliases] = line.split(' ')
    for (const name of [canonical.split('/').at(-1), ...aliases]) index.set(name, canonical)
  }
}
register(cities, [
  'moscow мск москва москве москву москвы', 'spb спб санкт-петербург санкт-петербурге питер питере',
  'novosibirsk нск новосибирск новосибирске новосибирска', 'vladivostok владивосток владивостоке',
  'kazan казань казани', 'ekaterinburg екатеринбург екатеринбурге екб yekaterinburg',
  'krasnoyarsk красноярск красноярске', 'irkutsk иркутск иркутске', 'omsk омск омске',
  'krasnodar краснодар краснодаре', 'barnaul барнаул барнауле', 'tomsk томск томске',
  'chelyabinsk челябинск челябинске', 'samara самара самаре', 'perm пермь перми',
  'rostov-na-donu ростов ростове ростов-на-дону ростове-на-дону', 'ufa уфа уфе',
  'tyumen тюмень тюмени', 'habarovsk хабаровск хабаровске khabarovsk',
  'voronezh воронеж воронеже', 'kemerovo кемерово', 'tula тула туле', 'volgograd волгоград волгограде',
  'novokuznetsk новокузнецк новокузнецке', 'chita чита чите', 'ulan-ude улан-удэ',
  'kurgan курган кургане', 'sochi сочи', 'orenburg оренбург оренбурге', 'saratov саратов саратове',
])
register(catalog, [
  'toyota тойота тойоту тойоты тойоте тоета тоету тайота тайоту',
  'toyota/camry камри кэмри кемри', 'toyota/corolla королла короллу корола королу',
  'toyota/prius приус', 'toyota/rav4 рав4 рав-4 rav-4', 'toyota/mark_ii марк-2 mark-ii',
  'toyota/land_cruiser ленд-крузер land-cruiser', 'toyota/land_cruiser_prado прадо prado',
  'toyota/hilux хайлюкс', 'toyota/yaris ярис', 'toyota/vitz витц', 'toyota/harrier харриер',
  'toyota/highlander хайлендер', 'toyota/alphard альфард', 'toyota/allion аллион',
  'honda хонда хонду', 'honda/fit фит', 'honda/civic цивик сивик', 'honda/accord аккорд',
  'honda/cr-v crv срв ср-в', 'honda/vezel везел', 'honda/freed фрид',
  'nissan ниссан нисан', 'nissan/leaf лиф', 'nissan/x-trail xtrail икстрейл',
  'nissan/qashqai кашкай', 'nissan/note ноут', 'nissan/juke жук', 'nissan/teana теана теану',
  'hyundai хендай хундай хенде', 'hyundai/solaris солярис', 'hyundai/creta крета крету',
  'hyundai/tucson туссан туксон', 'hyundai/sonata соната сонату',
  'kia киа кия', 'kia/rio рио', 'kia/sportage спортейдж', 'kia/sorento соренто', 'kia/k5 к5',
  'lada лада ладу ваз', 'lada/vesta веста весту', 'lada/granta гранта гранту', 'lada/priora приора приору',
  'volkswagen vw фольксваген фольцваген', 'volkswagen/polo поло', 'volkswagen/tiguan тигуан',
  'volkswagen/golf гольф', 'volkswagen/passat пассат', 'skoda шкода шкоду',
  'skoda/octavia октавия октавию', 'skoda/rapid рапид', 'skoda/kodiaq кодиак',
  'bmw бмв бэху', 'bmw/x5 х5', 'bmw/x3 х3', 'bmw/x6 х6', 'bmw/x1 х1',
  'audi ауди', 'audi/a4 а4', 'audi/a6 а6', 'audi/q5', 'audi/q7',
  'mercedes-benz mercedes мерседес мерседес-бенц мерс', 'lexus лексус',
  'mazda мазда мазду', 'mazda/cx-5 cx5 сх5', 'mazda/mazda3 мазда3', 'mazda/mazda6 мазда6',
  'mitsubishi мицубиси митсубиси', 'mitsubishi/outlander аутлендер', 'mitsubishi/lancer лансер',
  'renault рено', 'renault/logan логан', 'renault/duster дастер',
  'ford форд', 'ford/focus фокус', 'ford/mondeo мондео', 'subaru субару', 'subaru/forester форестер',
  'suzuki сузуки', 'chery чери', 'geely джили', 'haval хавал хавейл', 'tesla тесла теслу',
  'porsche порше', 'volvo вольво', 'chevrolet шевроле', 'opel опель', 'uaz уаз', 'byd', 'peugeot пежо',
])
const vehicle = /^(?:авто|автомобил[ьяеию]|машин(?:а|у|е|ы|ой)?|тач(?:к[аеиу]|ек)|дром[еа]?|drom|cars?|vehicles?)$/
// A bare word like “focus” or “note” is weak evidence of a car search.
// A make or a car noun still disambiguates it (Ford Focus, Nissan Note).
const ambiguous = new Set([
  'note', 'ноут', 'focus', 'фокус', 'fit', 'фит', 'golf', 'гольф', 'polo', 'поло', 'accord', 'аккорд',
  'жук', 'leaf', 'лиф', 'sonata', 'соната', 'сонату', 'rapid', 'рио', 'rio', 'a4', 'а4', 'a6', 'а6',
])
const context = new Set([
  'думаю подумываю планирую хочу купить покупку покупкой куплю приобрести ищу найди найти подбери подобрать',
  'выбери выбрать подыщи смотрю присматриваю присматриваюсь нужен нужна надо нужно нужны интересует интересуют',
  'нравится нравятся покажи посмотри помоги посоветуй мониторь глянь пожалуйста давай бы мне я нам быть можно',
  'где что как какие есть себе себя вариант варианты варианта вариантов предложения предложений объявления',
  'объявлений продажа рынке купле сейчас пока поиск продаже вечером пришли россии россия поищи ищем ищешь',
  'look looking for i me my a the am want buy to find search show please in sale russia listings options',
  'on by and price years цене ценой цена стоимостью бюджет бюджетом пределах руб рублей рубля рубль rub rubles',
  'roubles и в во к на по с до за от из для год года году годы г выпуска year budget',
].join(' ').split(' '))
const amounts = /(?:^| )(не старше|не дороже|не дешевле|не более|не больше|не меньше|не ранее|up to|at least|не позднее|от|до|с|по|за|после|from|under|over|min|max|since|before|after)? *(\d+(?:[.,]\d+)?)(?: *(миллион(?:а|ов)?|млн|лям(?:а|ов)?|тысяч(?:а|и|у)?|тыс|million|thousand|[кkmм]))?(?: *(км|km|километров|год[ауы]?|г|year))?(?= |$)/gu

function limits(query, out) {
  let invalid = false
  const rest = query.replace(amounts, (_, op, raw, unit, suffix) => {
    const scale = !unit ? 1 : /^(м|m|лям)/.test(unit) ? 1000000 : 1000
    const n = Math.round(Number(raw.replace(',', '.')) * scale)
    const km = suffix && /^(км|km|кил)/.test(suffix)
    const year = !km && !unit && n >= 1900 && n <= new Date().getFullYear() + 1
    if (!Number.isSafeInteger(n) || n < 1 || n > 1000000000 || (km && n > 2000000) ||
        (suffix && !km && !year) || (!unit && /[.,]/.test(raw)) || (!year && !km && n < 10000)) invalid = true
    const key = km ? 'km' : year ? 'year' : 'price'
    const min = ['с', 'от', 'после', 'не старше', 'не дешевле', 'не меньше', 'не ранее',
      'at least', 'since', 'from', 'after', 'over'].includes(op)
    const bound = key + (min ? 'Min' : 'Max')
    const delta = /^(?:после|after|over)$/.test(op) ? 1 : /^(?:before|under)$/.test(op) ? -1 : 0
    if (out[bound]) invalid = true
    out[bound] = n + delta
    if (year && !op) out.yearMin = n
    return ' '
  })
  for (const key of ['km', 'year', 'price']) {
    if ((out[key + 'Min'] || 0) > (out[key + 'Max'] || Infinity)) invalid = true
  }
  return invalid ? null : rest
}

export function carIntent(query) {
  if (typeof query !== 'string' || [...query].length > 100) return null
  let text = query.toLowerCase().replaceAll('ё', 'е').trim()
    .replace(/(\d)\s+(?=\d{3}(?:\D|$))/gu, '$1')
    .replace(/(?:^| )(?:от |с )?(\d+(?:[.,]\d+)?)\s*[-–—]\s*(\d+(?:[.,]\d+)?) *(млн|тыс|million|thousand|[кkмm])(?= |$)/g,
      ' от $1 $3 до $2 $3')
    .replace(/(?:^| )(?:от |с )?(\d+)\s*[-–—]\s*(\d+)(?= |$)/g, ' от $1 до $2')
    .replace(/(?:санкт петербург(?:е)?|saint petersburg|st petersburg)/g, 'спб')
    .replace(/land cruiser prado|ленд крузер прадо/g, 'prado')
    .replace(/land cruiser|ленд крузер/g, 'land-cruiser')
    .replace(/(?:рав|rav) 4/g, 'rav4').replace(/mark (?:ii|2)|марк 2/g, 'mark-ii')
    .replace(/(?:мазда|mazda) ([36])(?= |$)/g, 'mazda$1')
    .replace(/(?:полтора|полторы) (?:млн|миллиона|ляма)/g, '1.5 млн')
    .replace(/[,.!?](?!\d)/g, ' ').replaceAll('₽', ' руб ').replace(/\s+/g, ' ').trim()
  const tokens = text.split(' ')
  if (tokens.some(word => /^(?:стиральн|швейн|посудомоечн|кофейн|сушильн)/.test(word))) return null
  const carType = /^(?:кроссовер|седан|купе|внедорожник|хэтчбек|универсал|минивэн|suv|sedan|coupe|hatchback)s?$/
  if (!tokens.some(word => vehicle.test(word) || carType.test(word) ||
      (catalog.has(word) && !ambiguous.has(word)))) return null
  if (tokens.some(word => /^(?:заменить|ремонт|починить|продать|продаю|запчасти|страховка|parts|repair|sell)$/.test(word))) return null

  const out = {}
  let inconsistent = false
  text = text.replace(/(?:^| )(?:пробег(?:ом|у)?|mileage)(?: |$)/g, ' ')
  const rest = limits(text, out)
  if (rest === null) return { unsupported: true }
  for (const word of rest.split(' ').filter(Boolean)) {
    if (catalog.has(word)) {
      const [make, model] = catalog.get(word).split('/')
      if ((out.make && out.make !== make) || (out.model && model && out.model !== model)) inconsistent = true
      out.make = make
      if (model) out.model = model
    } else if (cities.has(word)) {
      const city = cities.get(word)
      if (out.city && out.city !== city) inconsistent = true
      out.city = city
    } else if (!vehicle.test(word) && !context.has(word)) inconsistent = true
  }
  if (/(?:пробег|mileage)/.test(query.toLowerCase()) && !out.kmMax && !out.kmMin) inconsistent = true
  return inconsistent ? { unsupported: true } : out
}

function search(intent, page) {
  const segments = [intent.city, intent.make, intent.model].filter(Boolean)
  if (page > 1) {
    if (!intent.make) segments.push('all')
    segments.push('page' + page)
  }
  const url = new URL(segments.length ? segments.join('/') + '/' : '/', origin)
  // Drom redirects round maximum prices to SEO paths. Always state a
  // positive lower bound so that one public listing page is sufficient.
  if (intent.priceMax || intent.priceMin) url.searchParams.set('minprice', intent.priceMin || 1)
  if (intent.priceMax) url.searchParams.set('maxprice', intent.priceMax)
  if (intent.yearMin) url.searchParams.set('minyear', intent.yearMin)
  if (intent.yearMax) url.searchParams.set('maxyear', intent.yearMax)
  return url.href
}

// These callbacks run inside fresh Chromium documents. Only public vehicle
// fields leave the page. Never read free text descriptions or seller data.
function cards() {
  const rows = []
  for (const card of [...document.querySelectorAll('[data-ftid="bulls-list_bull"]')].slice(0, 40)) {
    if (card.querySelector('[data-ftid="bull_sold"],[data-ftid^="bull_promotion_"],s,del')) continue
    const text = sel => card.querySelector(sel)?.textContent?.trim() || ''
    const title = card.querySelector('a[data-ftid="bull_title"]')
    if (!title) continue
    const inactive = /снят[оа]? с продажи|продан[оа]?|в архиве|под заказ|цена по запросу|битый|не на ходу/i.test(card.innerText)
    rows.push({
      url: title.getAttribute('href'), title: text('[data-ftid="bull_title"] h3'),
      price: text('[data-ftid="bull_price"]'), location: text('[data-ftid="bull_location"]'),
      inactive,
    })
  }
  const more = !!document.querySelector('a[data-ftid="component_pagination-item"]')
  return { rows, more }
}

function detail() {
  const text = sel => document.querySelector(sel)?.textContent?.trim() || ''
  const property = key => text('[data-ftid="specification-' + key + '"] [data-ftid="value"]')
  const root = document.querySelector('[data-ftid="page-title"]')
  const heading = root?.innerText || ''
  const state = document.querySelector('[data-ftid="bulletin-price"]')?.parentElement?.innerText || ''
  const inactive = !root || !!document.querySelector('[data-ftid="bulletin-sold"]') ||
    /снят[оа]? с продажи|продан[оа]?|в архиве|под заказ|объявление закрыто/i.test(heading + ' ' + state)
  return {
    url: document.querySelector('link[rel="canonical"]')?.getAttribute('href'),
    title: heading, price: text('[data-ftid="bulletin-price"]'),
    year: property('year'), mileage: property('mileage'), inactive,
  }
}

function amount(text, unit) {
  const s = String(text).replace(/\s+/g, ' ').trim()
  if (!unit.test(s)) return null
  return Number(s.replace(/\D/g, ''))
}

function within(n, min, max) {
  return Number.isSafeInteger(n) && n >= (min || 0) && n <= (max || 1000000000)
}

function validate(row, intent) {
  if (row.inactive || typeof row.url !== 'string' || row.url.length > 240) return null
  const path = listing.exec(row.url)
  if (!path || path[0] !== row.url || intent.city && path[1] !== intent.city ||
      intent.make && path[2] !== intent.make || intent.model && path[3] !== intent.model) return null
  const title = row.title.replace(/\s+/g, ' ').trim()
  const year = Number(/, ((?:19|20)\d{2})$/.exec(title)?.[1])
  const price = amount(row.price, /^[1-9][\d ]{0,14}₽?$/)
  if (!within(year, intent.yearMin, intent.yearMax || new Date().getFullYear() + 1) ||
      !within(price, intent.priceMin, intent.priceMax) ||
      !/^[\p{L}\d +./_(),&'-]{4,112}$/u.test(title) ||
      !/^[\p{L}\d .()-]{2,70}$/u.test(row.location)) return null
  return { url: row.url, title, year, price, location: row.location }
}

const format = value => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')

async function confirm(row, intent, visit, signal) {
  const data = await visit(row.url, detail, signal)
  const price = amount(data.price, /^[1-9][\d ]{0,14}₽$/)
  const mileage = amount(data.mileage, /^[\d ]{1,12}км(?:, без пробега по РФ)?$/)
  if (data.url !== row.url || data.inactive || price !== row.price || Number(data.year) !== row.year ||
      !data.title.replace(/\s+/g, ' ').includes(row.title)) return null
  if ((intent.kmMax || intent.kmMin) && !within(mileage, intent.kmMin, intent.kmMax)) return null
  const excerpt = [row.location]
  if (mileage !== null) excerpt.push(format(mileage) + ' км')
  else if (/^новый$/i.test(data.mileage)) excerpt.push(data.mileage)
  return {
    title: row.title + ' · ' + format(price) + ' ₽', excerpt: excerpt.join(' · '),
    url: row.url, site, created_at_i: 0,
    price, year: row.year, priceMin: intent.priceMin || 0, priceMax: intent.priceMax || 0,
    yearMin: intent.yearMin || 0, yearMax: intent.yearMax || 0,
  }
}

// null delegates unrelated interests to other sources. An empty list means
// no verified matches. Do not retry with a broader query or a new city.
export async function cars(query, visit, signal) {
  const intent = carIntent(query)
  if (!intent) return null
  if (intent.unsupported) return []
  const candidates = new Map()
  let requests = 0
  for (let page = 1; page <= 3 && candidates.size < 3; page++) {
    signal.throwIfAborted()
    requests++
    const { rows, more } = await visit(search(intent, page), cards, signal)
    for (const item of rows) {
      const row = validate(item, intent)
      if (row) candidates.set(row.url, row)
    }
    if (!more) break
  }
  // Use any remaining page budget to replace stale cards. Never exceed
  // six public documents, two concurrent tabs or three recommendations.
  const choice = [...candidates.values()].sort((a, b) => b.year - a.year || a.price - b.price)
    .slice(0, 6 - requests)
  const hits = []
  while (choice.length && hits.length < 3) {
    signal.throwIfAborted()
    const batch = choice.splice(0, Math.min(2, 3 - hits.length))
    const pair = await Promise.allSettled(batch.map(row => confirm(row, intent, visit, signal)))
    for (const check of pair) {
      if (check.status === 'fulfilled' && check.value) hits.push(check.value)
    }
  }
  signal.throwIfAborted()
  return hits
}
