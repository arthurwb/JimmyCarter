import { Client } from 'discord.js';
import cron from 'node-cron';

import { getRandomPokemon } from '../util/getRandomPokemon';

export function pokepoll(readyClient: Client<true>): void {
    console.log(`Initializing news scheduler for ${readyClient.user.tag}`);

    const reminderChannelId = process.env.REMINDER_CHANNEL_ID;

    if (!reminderChannelId) {
        console.error('REMINDER_CHANNEL_ID is missing from .env');
        return;
    }

    cron.schedule('0 19 * * *', async () => {
        try {
            const channel = await readyClient.channels.fetch(reminderChannelId);

            if (!channel || !channel.isTextBased() || !('send' in channel)) {
                console.error('Pokepoll reminder channel not found or cannot send messages.');
                return;
            }

            const pokemon1 = await getRandomPokemon();
            const pokemon2 = await getRandomPokemon();

            await channel.send({
                poll: {
                question: {
                    text: "❗❗Daily Pokepoll❗❗",
                },
                answers: [
                    {text: pokemon1, emoji: "1️⃣"},
                    {text: pokemon2, emoji: "2️⃣"}
                ],
                duration: 24,
                allowMultiselect: false,
                },
            });
            channel.send({
                files: [
                    `./pokemon/regular/${pokemon1}.png`,
                    `./pokemon/regular/${pokemon2}.png`
                ]
            })

        } catch (error: unknown) {
            console.error('Daily pokepoll failed:', error);
        }

    }, {
        timezone: 'America/New_York'
    });

    console.log('Pokepoll scheduler initialized. Runs daily at 7pm.');
}
