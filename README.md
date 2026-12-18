# Mi Agenda

Organizador personal de tareas, pendientes y pedidos de **Rearmate**.
Es una aplicación web progresiva (PWA) pensada para iPhone: se instala en la pantalla de inicio, funciona sin internet y guarda todo en el dispositivo.

## Funciones

- **Hoy**: fecha, tareas del día, atrasadas, pedidos que requieren atención, próximas entregas (7 días), resumen de saldo por cobrar y botón **+** para agregar una tarea.
- **Tareas**: crear, editar, completar (con *deshacer*), duplicar y eliminar. Título, descripción, fecha, hora opcional, prioridad (baja/media/alta), categoría y estado (pendiente/en proceso/completada). Filtros por estado y categoría, y búsqueda.
- **Pedidos**: cliente, teléfono (botones Llamar y WhatsApp), producto, cantidad, precio total, seña, **saldo calculado automáticamente**, fechas de pedido y entrega, método de entrega y observaciones. Seis estados, avance de estado con un toque y registro de pagos.
- **Calendario**: vista mensual con marcas (tareas, entregas, atrasos) y vista diaria. Deslizá a los costados para cambiar de mes o de día.
- **Ajustes** (botón ··· arriba a la derecha): tema claro/oscuro/automático, exportar e importar copias, copias automáticas, papelera, categorías y métodos de entrega editables.

## Protección de datos

- Los datos se guardan en **IndexedDB**, solo en el dispositivo. No se envían a ningún servidor.
- **Papelera**: lo eliminado se puede recuperar durante 30 días (además del botón *Deshacer*).
- **Copias automáticas internas**: una por día y otra antes de cada importación (se guardan las últimas 10).
- **Exportar copia**: genera un archivo `.json` que podés guardar en Archivos / iCloud Drive o enviarte. La app te avisa si pasó más de una semana sin exportar.
- **Importar copia**: *Combinar* (recomendado, no borra nada y no duplica) o *Reemplazar todo*.

> En iOS, si la app **no** está instalada en la pantalla de inicio, Safari puede borrar los datos de sitios que no usás en 7 días. Instalada como app, ese límite no aplica. Igual conviene exportar una copia cada tanto: si borrás la app del iPhone, sus datos se borran con ella.

## Estructura

```
index.html             Página principal
manifest.webmanifest   Datos de instalación (nombre, íconos, colores)
sw.js                  Service Worker: caché para funcionar sin conexión
css/styles.css         Estilos (claro y oscuro)
js/app.js              Interfaz: vistas, formularios, navegación
js/db.js               Almacenamiento IndexedDB, copias, papelera
js/sync.js             Punto de extensión para sincronización futura (desactivado)
js/utils.js            Fechas, dinero, utilidades
icons/                 Íconos de la app
tests/e2e.js           Pruebas automáticas (Playwright)
```

No usa librerías externas ni requiere compilación: son archivos estáticos.

## Preparada para sincronizar en la nube (a futuro)

Cada registro tiene un `id` único (UUID), `createdAt`, `updatedAt` y los borrados se marcan con `deletedAt` en lugar de eliminarse. `js/sync.js` ya contiene el algoritmo (enviar lo modificado desde la última sincronización, traer lo remoto y quedarse con lo más reciente); solo falta escribir un adaptador para el servicio que se elija.

## Publicar actualizaciones

Cuando cambies algún archivo, subí la versión en `sw.js` (`CACHE_VERSION`) y en `js/app.js` (`APP_VERSION`). Al abrir la app, aparecerá el aviso **"Hay una nueva versión · Actualizar"**.

## Pruebas

```
node tests/e2e.js
```

Ejecuta 24 pruebas en Chromium emulando la pantalla de un iPhone 12.
