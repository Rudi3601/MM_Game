import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// envDir: the server reads the same .env file, in the project folder. Vite only
// passes values starting with VITE_ on to the website.
export default defineConfig({ plugins: [react()], envDir: '..' });
