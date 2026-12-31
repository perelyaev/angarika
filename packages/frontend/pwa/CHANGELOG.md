# @angarika/pwa

## 3.34.1

### Patch Changes

- Service worker не кеширует запросы с `x-angarika-navigation: 1`: заголовок не
  входит в ключ Cache API, и закешированный документ мог подменять навигационный
  фрагмент.
