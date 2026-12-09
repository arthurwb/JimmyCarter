import cron from 'node-cron';

import { db } from '../database';
import config from '../../config.json';

export function lottery(): void {
    console.log('Initializing lottery scheduler.');

    cron.schedule(config.cron.lottery, async () => {
        try {
            await db.execute(`
                CREATE TABLE IF NOT EXISTS lottery (
                    number VARCHAR(4) NOT NULL,
                    date_created TEXT NOT NULL
                )
            `);

            const number = String(
                Math.floor(Math.random() * (config.lottery.numberMax - config.lottery.numberMin + 1)) +
                config.lottery.numberMin
            ).padStart(4, '0');
            await db.execute(
                'INSERT INTO lottery (`number`, date_created) VALUES (?, ?)',
                [number, new Date().toISOString()]
            );

            console.log(`Nightly lottery number saved: ${number}`);
        } catch (error: unknown) {
            console.error('Nightly lottery job failed:', error);
        }
    }, {
        timezone: config.timezone,
    });

    console.log(`Lottery scheduler initialized: ${config.cron.lottery} (${config.timezone}).`);
}
