/** The `data-testid`s of `WeatherWidgetTile` (part of the E3 integration contract). */
export const WEATHER_WIDGET_TEST_IDS = {
  /** The tile root; carries `data-size`. */
  tile: 'weather-widget-tile',
  /** The forecast face (no active alert). */
  forecast: 'weather-widget-forecast',
  /** The warning face (an active product). */
  warning: 'weather-widget-warning',
  zone: 'weather-widget-zone',
  temperature: 'weather-widget-temperature',
  noAlerts: 'weather-widget-no-alerts',
  /** The link to `/weather` (forecast face, `standard` only). */
  link: 'weather-widget-site-link',
  /** The verbatim headline; the permalink link itself when `standard`. */
  headline: 'weather-widget-headline',
  count: 'weather-widget-alert-count',
  /** "PENDING" with its clock icon (a pending `top` only). */
  pending: 'weather-widget-pending',
} as const
