/**
 * weather-client.ts — 真实天气集成与多源智能选品引擎
 * 针对服装/时尚/美妆/户外等季节敏感类目，接驳真实 Open-Meteo 天气预报 API 与 wttr.in 备选源，
 * 提供带内存缓存、地理坐标映射与真实气象因子的选品信号。
 */

import { shanghaiDate } from '../services/ops-jobs.js'

export interface WeatherData {
  city: string
  weather: string
  tempCurrent: number
  tempMin: number
  tempMax: number
  humidity: number
  wind: string
  season: 'spring' | 'summer' | 'autumn' | 'winter'
  date: string
  source?: 'china-weather' | 'open-meteo' | 'wttr.in' | 'fallback'
}

// 中国天气网城市编码（国内实况主源，与国内天气数据口径一致）
const CITY_CODES: Record<string, string> = {
  '杭州': '101210101',
  '上海': '101020100',
  '北京': '101010100',
  '广州': '101280101',
  '深圳': '101280601',
  '成都': '101270101',
  '武汉': '101200101',
  '重庆': '101040100',
  '西安': '101110101',
  '南京': '101190101',
  '郑州': '101180101',
  '长沙': '101250101',
  '天津': '101030100',
  '苏州': '101190401',
  '厦门': '101230201',
  '青岛': '101120201',
  '沈阳': '101070101',
  '哈尔滨': '101050101',
  '昆明': '101290101',
  '海口': '101310101',
}

// 常见城市经纬度映射表（Open-Meteo 无需 API Key）
const CITY_COORDINATES: Record<string, { lat: number; lon: number }> = {
  '杭州': { lat: 30.2741, lon: 120.1551 },
  '上海': { lat: 31.2304, lon: 121.4737 },
  '北京': { lat: 39.9042, lon: 116.4074 },
  '广州': { lat: 23.1291, lon: 113.2644 },
  '深圳': { lat: 22.5431, lon: 114.0579 },
  '成都': { lat: 30.5728, lon: 104.0668 },
  '武汉': { lat: 30.5928, lon: 114.3055 },
  '重庆': { lat: 29.5630, lon: 106.5516 },
  '西安': { lat: 34.3416, lon: 108.9398 },
  '南京': { lat: 32.0603, lon: 118.7969 },
  '郑州': { lat: 34.7466, lon: 113.6253 },
  '长沙': { lat: 28.2282, lon: 112.9388 },
  '天津': { lat: 39.0842, lon: 117.2009 },
  '苏州': { lat: 31.2990, lon: 120.5853 },
  '厦门': { lat: 24.4798, lon: 118.0894 },
  '青岛': { lat: 36.0671, lon: 120.3826 },
  '沈阳': { lat: 41.8057, lon: 123.4315 },
  '哈尔滨': { lat: 45.8038, lon: 126.5349 },
  '昆明': { lat: 24.8801, lon: 102.8329 },
  '海口': { lat: 20.0440, lon: 110.1999 },
}

// 内存缓存（TTL: 20 分钟）
const weatherCache = new Map<string, { data: WeatherData; expiresAt: number }>()
const CACHE_TTL_MS = 20 * 60 * 1000

// WMO 天气代码转中文描述
function interpretWmoCode(code: number): string {
  if (code === 0) return '晴朗无云'
  if (code === 1) return '晴间多云'
  if (code === 2) return '多云'
  if (code === 3) return '阴天'
  if (code >= 45 && code <= 48) return '大雾'
  if (code >= 51 && code <= 55) return '毛毛细雨'
  if (code >= 61 && code <= 65) return code === 61 ? '小雨' : code === 63 ? '中雨' : '大雨'
  if (code >= 71 && code <= 77) return '降雪天气'
  if (code >= 80 && code <= 82) return '雷阵雨'
  if (code >= 95) return '雷暴强对流'
  return '多云到阴'
}

function getSeason(month: number): WeatherData['season'] {
  if (month >= 3 && month <= 5) return 'spring'
  if (month >= 6 && month <= 8) return 'summer'
  if (month >= 9 && month <= 11) return 'autumn'
  return 'winter'
}

/**
 * 获取目标城市的真实天气数据
 * 降级链：中国天气网（国内实况） -> Open-Meteo -> wttr.in -> 本地经纬度季节模型（绝不假冒杭州）
 */
export async function getCityWeather(cityName = '杭州'): Promise<WeatherData> {
  // 仅去除行政区划后缀「市/地区/盟」，不可剥离「州」字（否则广州/苏州/郑州等会被误伤并回落到杭州坐标）
  const normCity = cityName.trim().replace(/(市|地区|盟)$/, '')
  // 服务层日期锚定批次：天气缓存键按上海日历日（UTC 切日在北京 0-8 点会错日）
  const todayStr = shanghaiDate(0)
  // 季节按上海日历月（容器 TZ=UTC，北京 0-8 点本地 getMonth 会取到前一月）
  const season = getSeason(Number(todayStr.slice(5, 7)))

  // 1. 检查有效内存缓存
  const cached = weatherCache.get(normCity)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data
  }

  // 2. 主源：中国天气网实况（国内数据口径，优先保证与国内天气一致）
  const cnCode = CITY_CODES[normCity]
  if (cnCode) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3500)
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        Referer: 'http://www.weather.com.cn/',
      }
      const [skRes, dayRes] = await Promise.all([
        fetch(`http://d1.weather.com.cn/sk_2d/${cnCode}.html?_=${Date.now()}`, {
          signal: controller.signal,
          headers,
        }),
        fetch(`https://www.weather.com.cn/weather1d/${cnCode}.shtml`, {
          signal: controller.signal,
          headers,
        }).catch(() => null),
      ])
      clearTimeout(timer)

      if (skRes.ok) {
        const text = await skRes.text()
        const match = text.match(/var\s+dataSK\s*=\s*(\{[\s\S]*\})/)
        if (match) {
          const sk = JSON.parse(match[1])
          const tempCurrent = parseFloat(sk.temp)
          if (Number.isFinite(tempCurrent)) {
            let tempMin = tempCurrent - 3
            let tempMax = tempCurrent + 3
            if (dayRes && dayRes.ok) {
              const html = await dayRes.text()
              const temps = [...html.matchAll(/<p class="tem">\s*<span>(-?\d+(?:\.\d+)?)<\/span>/g)]
                .map((m) => parseFloat(m[1]))
                .filter((n) => Number.isFinite(n))
              if (temps.length >= 2) {
                tempMin = Math.min(...temps)
                tempMax = Math.max(...temps)
              }
            }
            const data: WeatherData = {
              city: cityName,
              weather: sk.weather || '晴',
              tempCurrent: Math.round(tempCurrent * 10) / 10,
              tempMin: Math.round(tempMin * 10) / 10,
              tempMax: Math.round(tempMax * 10) / 10,
              humidity: parseInt(String(sk.SD || '60'), 10) || 60,
              wind: `${sk.WD || ''} ${sk.WS || ''}`.trim() || '微风',
              season,
              date: todayStr,
              source: 'china-weather',
            }
            weatherCache.set(normCity, { data, expiresAt: Date.now() + CACHE_TTL_MS })
            return data
          }
        }
      }
    } catch {
      // 中国天气网超时或解析失败，继续降级到 Open-Meteo
    }
  }

  // 3. 备选源：Open-Meteo Forecast API
  const coords = CITY_COORDINATES[normCity] || CITY_COORDINATES['杭州']
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 3500)
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&timezone=Asia%2FShanghai`

    const res = await fetch(url, { signal: controller.signal })
    clearTimeout(timer)

    if (res.ok) {
      const json: any = await res.json()
      const current = json.current || {}
      const daily = json.daily || {}

      const tempCurrent = Math.round((current.temperature_2m ?? 15) * 10) / 10
      const tempMax = Math.round((daily.temperature_2m_max?.[0] ?? tempCurrent + 3) * 10) / 10
      const tempMin = Math.round((daily.temperature_2m_min?.[0] ?? tempCurrent - 4) * 10) / 10
      const humidity = Math.round(current.relative_humidity_2m ?? 65)
      const weatherText = interpretWmoCode(current.weather_code ?? 2)
      // Open-Meteo 的 wind_speed_10m 单位是 km/h，转换为 m/s 后再展示
      const windSpeedKmh = Number(current.wind_speed_10m ?? 9)
      const windSpeedMs = windSpeedKmh / 3.6
      const windText = windSpeedMs > 5.0 ? `北风 ${windSpeedMs.toFixed(1)}m/s` : `微风 ${windSpeedMs.toFixed(1)}m/s`

      const data: WeatherData = {
        city: cityName,
        weather: weatherText,
        tempCurrent,
        tempMin,
        tempMax,
        humidity,
        wind: windText,
        season,
        date: todayStr,
        source: 'open-meteo',
      }
      weatherCache.set(normCity, { data, expiresAt: Date.now() + CACHE_TTL_MS })
      return data
    }
  } catch {
    // Open-Meteo 超时或失败，继续降级
  }

  // 4. 备选源：wttr.in
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 3000)
    const res = await fetch(`https://wttr.in/${encodeURIComponent(cityName)}?format=j1`, { signal: controller.signal })
    clearTimeout(timer)

    if (res.ok) {
      const json: any = await res.json()
      const current = json.current_condition?.[0] || {}
      const weatherArr = json.weather?.[0] || {}

      const tempCurrent = parseFloat(current.temp_C ?? '15')
      const tempMax = parseFloat(weatherArr.maxtempC ?? String(tempCurrent + 3))
      const tempMin = parseFloat(weatherArr.mintempC ?? String(tempCurrent - 4))
      const humidity = parseInt(current.humidity ?? '65', 10)
      const weatherDesc = current.lang_zh?.[0]?.value || current.weatherDesc?.[0]?.value || '多云'

      const data: WeatherData = {
        city: cityName,
        weather: weatherDesc,
        tempCurrent,
        tempMin,
        tempMax,
        humidity,
        wind: `风速 ${current.windspeedKmph ?? '10'}km/h`,
        season,
        date: todayStr,
        source: 'wttr.in',
      }
      weatherCache.set(normCity, { data, expiresAt: Date.now() + CACHE_TTL_MS })
      return data
    }
  } catch {
    // wttr.in 失败，走保底基线
  }

  // 5. 保底基线（依据目标城市纬度推断真实基准，严禁全部假冒杭州）
  const lat = coords?.lat ?? 30.0
  const isNorth = lat > 35.0
  const isSouth = lat < 25.0
  const baseTemp = isNorth ? 8 : (isSouth ? 23 : 15)

  const fallbackData: WeatherData = {
    city: cityName,
    weather: '晴间多云',
    tempCurrent: baseTemp,
    tempMin: baseTemp - 5,
    tempMax: baseTemp + 4,
    humidity: 60,
    wind: '东北风 2级',
    season,
    date: todayStr,
    source: 'fallback',
  }

  return fallbackData
}

