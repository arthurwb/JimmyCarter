import { Client } from 'discord.js';
import cron from 'node-cron';

import fortunes from '../../responses/fortunes.json';
import config from '../../config.json';

export function fortunesReminder(readyClient: Client<true>): void {
    console.log(`Initializing fortunes scheduler for ${readyClient.user.tag}`);

    const reminderChannelId = process.env.REMINDER_CHANNEL_ID;
    if (!reminderChannelId) {
        console.error('REMINDER_CHANNEL_ID is missing from .env');
        return;
    }

    cron.schedule(config.cron.fortunes, async () => {
        try {
            const channel = await readyClient.channels.fetch(reminderChannelId);
            if (!channel || !channel.isTextBased() || !('send' in channel)) {
                console.error('Fortunes channel not found or cannot send messages.');
                return;
            }

            const randomItem = <T>(items: T[]): T => items[Math.floor(Math.random() * items.length)];
            const user = randomItem(fortunes.users);
            const energy = randomItem(fortunes.energy);
            const seekOmen = randomItem(fortunes.omen);
            const avoidOmen = randomItem(fortunes.omen);
            const day = randomItem(fortunes.day);

            await channel.send(
                `**${user}**.\n` +
                `Your energy today is: **${energy}**\n` +
                `You should seek **${seekOmen}**, which avoiding **${avoidOmen}**.\n` +
                `You are going to have a *${day}* day.`
            );
            console.log(`Daily fortune sent for ${user}.`);
        } catch (error: unknown) {
            console.error('Daily fortunes job failed:', error);
        }
    }, {
        timezone: config.timezone,
    });

    console.log(`Fortunes scheduler initialized: ${config.cron.fortunes} (${config.timezone}).`);
}
