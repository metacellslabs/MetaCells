process.env.METACELLS_ROLE = process.env.METACELLS_ROLE || 'worker';

await import('../server.js');
