# Brigadas Acabados

App para el móvil con las notas de máquinas: fotos, audios y el texto de cada audio.
Las fotos y audios **no** están en este repositorio. Se guardan solo dentro del móvil (y en las copias de seguridad).

## 1. Publicarla en GitHub Pages (una sola vez)

1. Crea un repositorio nuevo en GitHub (por ejemplo `brigadas-acabados`).
2. Sube **todos** los archivos de esta carpeta (incluida la carpeta `icons`) a la raíz del repositorio.
3. En el repositorio: **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: main / (root) → Save**.
4. Al cabo de 1 o 2 minutos la app estará en `https://TU-USUARIO.github.io/brigadas-acabados/`.

## 2. Preparar el paquete (en el ordenador, con Google Chrome)

1. Abre la dirección de la app en **Chrome** en el ordenador.
2. Pulsa **«Preparar paquete desde carpeta»** y elige la carpeta **«audios y fotos curro»**.
3. Deja marcada la opción **«Pasar también los audios a texto»** y pulsa **Empezar**.
   La primera vez descarga el motor de texto (unos 250 MB). Si va muy lento, en Ajustes puedes poner la calidad «Normal».
4. Al terminar, revisa el informe y pulsa **«Descargar paquete para el móvil»**.

La app solo **lee** la carpeta. No cambia nada en tu ordenador.

## 3. Instalarla en el móvil de tu padre (Android)

1. Pasa el paquete (`Brigadas-Acabados-paquete-….zip`) al móvil por cable, a la carpeta **Descargas**.
2. Abre la dirección de la app en **Chrome** en el móvil → menú ⋮ → **«Instalar aplicación»** (o «Añadir a pantalla de inicio»).
   Aparecerá el icono del tren con el nombre **Brigadas Acabados**.
3. Abre la app → **«Importar mis máquinas»** → elige el paquete. Cuando termine, ya se puede borrar el .zip de Descargas.

## Copias de seguridad

Pantalla de inicio → **«Hacer copia»**:
- **Copia completa**: todo (la primera vez).
- **Solo lo nuevo**: solo lo añadido o cambiado desde la última copia (ocupa muy poco).

Después: **«Enviar a Google Drive u otra app»** o **«Guardar en el teléfono»**.
Para recuperar en un móvil nuevo: Ajustes → **«Importar paquete o recuperar una copia»** → primero la completa y después las de «solo lo nuevo», en orden.

## Cambiar algo de la app

Modifica los archivos, súbelos a GitHub y **sube el número `VERSION` de `sw.js`** (por ejemplo `v1.0.1`).
El móvil mostrará «Hay una versión nueva → Actualizar». Los datos de tu padre no se tocan.
