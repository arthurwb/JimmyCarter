import { Client } from 'discord.js';
import cron from 'node-cron';

import { getNews } from '../util/getNews';
import newsJSON from '../../responses/news.json';
import config from '../../config.json';

export function news(readyClient: Client<true>): void {
    console.log(`Initializing news scheduler for ${readyClient.user.tag}`);

    const reminderChannelId = process.env.REMINDER_CHANNEL_ID;

    if (!reminderChannelId) {
        console.error('REMINDER_CHANNEL_ID is missing from .env');
        return;
    }

    cron.schedule(config.cron.news, async () => {
        try {
            const channel = await readyClient.channels.fetch(reminderChannelId);

            if (!channel || !channel.isTextBased() || !('send' in channel)) {
                console.error('Reminder channel not found or cannot send messages.');
                return;
            }

            const newsHeadline = await getNews();

            const endings = newsJSON.endings;

            const ending = endings[
                Math.floor(Math.random() * endings.length)
            ];

            if (Math.random() < 0.5) {
                await channel.send(
                   `I just read an article titled "${newsHeadline}". ${ending}`
                );
                console.log('Daily noon event completed.');
            } else {
                console.log('News skipped today.');
            }

        } catch (error: unknown) {
            console.error('Daily event failed:', error);
        }

    }, {
        timezone: config.timezone
    });

    console.log(`News scheduler initialized: ${config.cron.news} (${config.timezone}).`);
}
