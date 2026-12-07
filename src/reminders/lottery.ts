import cron from 'node-cron';

import { db } from '../database';

export function lottery(): void {
    console.log('Initializing lottery scheduler.');

    cron.schedule('0 0 * * *', async () => {
        try {
            await db.execute(`
                CREATE TABLE IF NOT EXISTS lottery (
                    number VARCHAR(4) NOT NULL,
                    date_created TEXT NOT NULL
                )
            `);

            const number = String(Math.floor(Math.random() * 9999) + 1).padStart(4, '0');
            await db.execute(
                'INSERT INTO lottery (`number`, date_created) VALUES (?, ?)',
                [number, new Date().toISOString()]
            );

            console.log(`Nightly lottery number saved: ${number}`);
        } catch (error: unknown) {
            console.error('Nightly lottery job failed:', error);
        }
    }, {
        timezone: 'America/New_York',
    });

    console.log('Lottery scheduler initialized. Runs daily at midnight.');
}
