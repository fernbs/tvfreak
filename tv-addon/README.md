# TVFREAK en la tele

Este Worker sirve los catálogos y registra las pausas de la app de Android TV. Usa la base D1 de TVFREAK. Mantén en Cloudflare los secretos TMDB_TOKEN y ACTIVATION_PIN. Los catálogos de la biblioteca se consultan sin iniciar sesión. La sincronización de reproducción requiere vincular la tele.

Para actualizar el algoritmo de recomendaciones, edita `src/lib/recommend.ts` y regenera el bloque del complemento desde la raíz del proyecto.

```sh
node scripts/sync-taste.mjs tv-addon/worker.js
npm test
```

El despliegue de la rama principal ejecuta las pruebas con SQLite efímera antes de aplicar las migraciones. Despliega primero el Worker de la web y después este complemento. Los iconos y APK se distribuyen en las versiones de NuvioTV y tvfreak-tv.
