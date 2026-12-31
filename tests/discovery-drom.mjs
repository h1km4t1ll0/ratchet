// Public Drom integration. Ordinary tests are offline and contain invented vehicles.
import assert from 'node:assert/strict'
import { carIntent, cars } from '../runtime/computer/drom.mjs'

const moscow = 'Подумываю купить тойоту камри в Москве до 2,5 млн от 2018 года'
const noNetwork = () => assert.fail('Unexpected external request')
const site = 'https://auto.drom.ru/'
const signal = AbortSignal.timeout(30000)

function listing(id, patch = {}) {
  return {
    url: site + 'moscow/toyota/camry/' + id + '.html',
    title: 'Toyota Camry, 2021', location: 'Москва', price: '2 100 000 ₽',
    ...patch,
  }
}
function page(row, patch = {}) {
  return {
    url: row.url, title: 'Продажа ' + row.title + ' год в Москве',
    price: row.price, mileage: '72 000 км', year: '2021', ...patch,
  }
}

async function offline() {
  const clean = 'Toyota Camry в Москве до 2,5 млн от 2018 года'
  assert.deepEqual(carIntent(moscow), carIntent(clean))
  assert.equal(carIntent(clean).priceMax, 2500000)
  assert.equal(carIntent(clean).yearMin, 2018)
  assert.equal(carIntent('ищу Камри до 2 млн в Москве').priceMax, 2000000)
  assert.equal(carIntent('ищу машину до 1500000 в Новосибирске').city, 'novosibirsk')
  assert.equal(carIntent('Ищу тачку за 850 тысяч в СПб').priceMax, 850000)
  assert.equal(carIntent('Camry до 2 000 000').priceMax, 2000000)
  assert.equal(carIntent('Toyota Camry in Moscow up to 2.5 million rubles').priceMax, 2500000)
  assert.equal(carIntent('Камри от 1,8 млн до 2 млн с 2019 по 2022').yearMax, 2022)
  assert.equal(carIntent('Камри от 1,8 млн до 2 млн с 2019 по 2022').priceMin, 1800000)
  assert.equal(carIntent('Ищу тойота камри до 2 млн пробег до 100 тыс км').kmMax, 100000)
  assert.deepEqual(carIntent('bmw 1,5–2 млн в мск 2018–2021'), {
    make: 'bmw', city: 'moscow', priceMin: 1500000, priceMax: 2000000, yearMin: 2018, yearMax: 2021,
  })
  for (const word of ['тачки', 'тачку', 'тачка', 'машину', 'автомобиль', 'машины', 'car'])
    assert.deepEqual(carIntent(word), {})
  assert.deepEqual(carIntent('тойоту камри'), { make: 'toyota', model: 'camry' })
  assert.deepEqual(carIntent('Nissan Note'), { make: 'nissan', model: 'note' })

  for (const q of ['street photography', 'Как приготовить омлет?', 'Что такое астрономия?',
    'поймать фокус на фото', 'стиральная машина', 'camera focus', 'ноут для разработки', 'гитара аккорд'])
    assert.equal(await cars(q, noNetwork, signal), null)
  for (const q of [
    'Ищу Toyota Corolla Camry', 'Ищу Toyota в Омске в Москве', 'Нужна машина от 3 млн до 2 млн',
    'Ищу машину до 500 тыс долларов', 'ТаЧКА с доставкой из Китая', 'Camry в Неизвестнограде',
    'Ищу Camry http://localhost', 'Куплю машину до 20 000 000 000', 'Toyota Camry без пробега',
    'Куплю камри не дороже 2010 года и не старше 2021 года', 'Ищу авто от 2500 года',
    'Камри до 2 млн только с полным приводом', 'Ищу седан до 2000000', 'Toyota Camry с АКПП',
  ]) assert.deepEqual(await cars(q, noNetwork, signal), [], q)

  const bad = [
    { url: 'https://auto.drom.ru.example.org/moscow/toyota/camry/123456789.html' },
    { url: 'https://127.0.0.1/moscow/toyota/camry/123456789.html' },
    { url: site + 'moscow/toyota/camry/12345678.html?next=1' },
    { url: site + 'moscow/toyota/camry/12345678.html\n' },
    { url: site + 'kazan/toyota/camry/12345678.html' },
    { url: site + 'moscow/toyota/corolla/12345678.html' },
    { price: '2 500 001 ₽' }, { price: 'договорная' }, { price: '21 000 ₽/мес.' },
    { title: 'Toyota Camry, 2017' }, { location: '' }, { inactive: true },
  ].map((patch, i) => listing(10000000 + i, patch))
  const good = [listing('13345678'), listing('23345678'), listing('33345678')]
  const calls = []
  const visit = async url => {
    calls.push(url)
    if (calls.length === 1) return { rows: [...bad, good[0], ...good], more: false }
    const row = good.find(item => item.url === url)
    assert.ok(row, 'Unexpected listing ' + url)
    return page(row)
  }
  const hits = await cars(moscow, visit, signal)
  assert.equal(hits.length, 3)
  assert.equal(calls.length, 4)
  assert.equal(new Set(hits.map(item => item.url)).size, 3)
  const search = new URL(calls[0])
  assert.equal(search.origin, site.slice(0, -1))
  assert.equal(search.pathname, '/moscow/toyota/camry/')
  assert.equal(search.searchParams.get('maxprice'), '2500000')
  assert.equal(search.searchParams.get('minyear'), '2018')
  for (const hit of hits) {
    assert.equal(hit.site, 'auto.drom.ru')
    assert.match(hit.title, /2021.*2 100 000 ₽/)
    assert.match(hit.excerpt, /Москва.*72 000 км/)
    assert.equal(hit.created_at_i, 0)
    assert.equal(hit.price, 2100000)
    assert.equal(hit.year, 2021)
    assert.equal(hit.priceMin, 0)
    assert.equal(hit.priceMax, 2500000)
    assert.equal(hit.yearMin, 2018)
    assert.equal(hit.yearMax, 0)
  }
  for (const patch of [
    { url: site + 'omsk/toyota/camry/13345678.html' }, { price: '3 000 000 ₽' },
    { inactive: true }, { year: '2004' }, { title: 'Продажа Honda Fit, 2021' },
  ]) {
    const probe = async url => url === good[0].url ? page(good[0], patch) : { rows: [good[0]], more: false }
    assert.deepEqual(await cars(clean, probe, signal), [])
  }
  const invalidMileage = async url => url === good[0].url ? page(good[0], { mileage: '101 000 км' }) :
    { rows: [good[0]], more: false }
  assert.deepEqual(await cars('Камри пробег до 100 тыс км', invalidMileage, signal), [])

  const requests = []
  const paged = async url => {
    requests.push(url)
    if (requests.length <= 2) return { rows: [], more: true }
    if (requests.length === 3) return { rows: [...good, listing('43345678')], more: true }
    const row = good.find(item => item.url === url)
    if (row === good[0]) throw Error('Unavailable detail page')
    return page(row, { mileage: '21 000 км, без пробега по РФ' })
  }
  const some = await cars('машина до 2500000 в Москве', paged, signal)
  assert.equal(requests.length, 6)
  assert.equal(requests[2], site + 'moscow/all/page3/?minprice=1&maxprice=2500000')
  assert.equal(some.length, 2)
  assert.equal(some[0].excerpt, 'Москва · 21 000 км')
  assert.equal(some[0].yearMin, 0)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(cars(clean, noNetwork, controller.signal), { name: 'AbortError' })
  console.log('PASS  Drom intent, price and date limits, approved URLs, canonical listing details and deduplication')
}

await offline()
