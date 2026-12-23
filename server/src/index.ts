// Entry point. Run with:  npm start

import { startServer } from './server/GameServer';

const PORT = Number(process.env.PORT ?? 8080);

const server = startServer(PORT);
server.on('listening', () => console.log(`Click Trading server on ws://localhost:${PORT}`));
server.on('error', err => {
  console.error(`Could not start the server: ${err.message}`);
  process.exit(1);
});
