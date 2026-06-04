# Neon Brawl Online

Juego 2D web multijugador para abrir en Chrome. Incluye:

- Registro y login con contraseña hasheada.
- Amigos, solicitudes y estado online.
- Salas públicas/privadas para jugar con amigos.
- Combate 2D online con Socket.IO.
- Mapa ambientado, enemigos, oleadas, jefe, items, pociones, oro, XP y niveles.
- Barras de vida, energía, cooldowns, chat, ranking y configuración de gráficos.

## Cómo jugar local

1. Instalar Node.js 18 o superior.
2. Abrir una terminal dentro de la carpeta del proyecto.
3. Ejecutar:

```bash
npm install
npm start
```

4. Abrir Chrome en:

```text
http://localhost:3000
```

## Para jugar con amigos

Opción rápida en la misma red Wi-Fi:

1. En tu PC ejecutá `npm start`.
2. Averiguá tu IP local. En Windows: `ipconfig`.
3. Tus amigos entran desde Chrome a `http://TU-IP:3000`.

Opción 100% online:

- Subí este proyecto a Render, Railway, Fly.io, VPS o cualquier hosting Node.js.
- Comando de inicio: `npm start`.
- Puerto: usa automáticamente `process.env.PORT`.

## Controles

- WASD: moverse.
- J o click izquierdo: ataque básico.
- K o click derecho: habilidad especial.
- L o Shift: dash.
- E: abrir cofres / interactuar.
- R: usar poción.
- Enter: enviar chat.
- F11 o botón de pantalla completa: pantalla completa.

## Importante

El archivo `db/users.json` guarda usuarios y progreso en modo simple. Para un juego publicado con muchos jugadores conviene cambiarlo por una base de datos real, como PostgreSQL o MongoDB.
