export type WeatherSummary = {
  city: string;
  temperatureC: number;
  apparentTemperatureC: number;
  conditionPt: string;
  tempMinC: number | null;
  tempMaxC: number | null;
  precipitationProbability: number | null;
};

const WEATHER_CACHE = new Map<string, { expiresAt: number; data: WeatherSummary }>();
const WEATHER_TTL_MS = 30 * 60 * 1000;

export function describeWmoWeatherCodePt(code: number): string {
  if (code === 0) return "céu limpo";
  if (code === 1) return "sol com poucas nuvens";
  if (code === 2) return "parcialmente nublado";
  if (code === 3) return "nublado";
  if (code === 45 || code === 48) return "nevoeiro / neblina";
  if (code >= 51 && code <= 57) return "garoa / chuvisco";
  if (code >= 61 && code <= 67) return "chuva";
  if (code >= 71 && code <= 77) return "neve / geada";
  if (code >= 80 && code <= 82) return "pancadas de chuva";
  if (code >= 95) return "chuva com trovoadas";
  return "tempo variável";
}

export async function geocodeCity(
  cityQuery: string,
): Promise<{ name: string; lat: number; lon: number; timezone?: string } | null> {
  const clean = cityQuery.trim();
  if (clean.length < 2) return null;

  try {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(clean)}&count=1&language=pt&format=json`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(4000),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;

    const json = (await res.json()) as {
      results?: Array<{
        name?: string;
        admin1?: string;
        latitude?: number;
        longitude?: number;
        timezone?: string;
      }>;
    };
    const first = json.results?.[0];
    if (!first || typeof first.latitude !== "number" || typeof first.longitude !== "number") {
      return null;
    }

    const formattedName = first.admin1 ? `${first.name}, ${first.admin1}` : (first.name || clean);
    return {
      name: formattedName,
      lat: first.latitude,
      lon: first.longitude,
      timezone: first.timezone,
    };
  } catch {
    return null;
  }
}

export async function getCurrentWeatherSummary(params: {
  lat: number | null;
  lon: number | null;
  cityName: string | null;
  timezone?: string;
}): Promise<WeatherSummary | null> {
  let lat = params.lat;
  let lon = params.lon;
  let city = params.cityName?.trim() || "";

  if ((!lat || !lon) && city) {
    const geo = await geocodeCity(city);
    if (!geo) return null;
    lat = geo.lat;
    lon = geo.lon;
    city = geo.name;
  }

  if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }

  const cacheKey = `${lat.toFixed(2)}:${lon.toFixed(2)}`;
  const cached = WEATHER_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  try {
    const tz = encodeURIComponent(params.timezone || "America/Sao_Paulo");
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=${tz}&forecast_days=1`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(3000),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;

    const json = (await res.json()) as {
      current?: {
        temperature_2m?: number;
        apparent_temperature?: number;
        weather_code?: number;
      };
      daily?: {
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
        precipitation_probability_max?: number[];
      };
    };

    if (typeof json.current?.temperature_2m !== "number") return null;

    const summary: WeatherSummary = {
      city: city || "sua cidade",
      temperatureC: Math.round(json.current.temperature_2m),
      apparentTemperatureC: Math.round(json.current.apparent_temperature ?? json.current.temperature_2m),
      conditionPt: describeWmoWeatherCodePt(Number(json.current.weather_code ?? 0)),
      tempMinC:
        typeof json.daily?.temperature_2m_min?.[0] === "number"
          ? Math.round(json.daily.temperature_2m_min[0])
          : null,
      tempMaxC:
        typeof json.daily?.temperature_2m_max?.[0] === "number"
          ? Math.round(json.daily.temperature_2m_max[0])
          : null,
      precipitationProbability:
        typeof json.daily?.precipitation_probability_max?.[0] === "number"
          ? Math.round(json.daily.precipitation_probability_max[0])
          : null,
    };

    WEATHER_CACHE.set(cacheKey, { expiresAt: Date.now() + WEATHER_TTL_MS, data: summary });
    return summary;
  } catch {
    return null;
  }
}
