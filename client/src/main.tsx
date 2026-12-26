import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startAuth, takeReturnRoom } from './auth';
import { connect, setRoomInAddress } from './connection';
import './styles.css';

// Back from signing in on an invite? Return to that room.
const room = takeReturnRoom();
if (room) setRoomInAddress(room);

startAuth();
connect();
createRoot(document.getElementById('root')!).render(<App />);
