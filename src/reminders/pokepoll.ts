
import { Client, DiscordAPIError } from 'discord.js';
import cron from 'node-cron';
import { RowDataPacket } from 'mysql2';

import { getRandomPokemon } from '../util/getRandomPokemon';
import { getPokemonSprite } from '../util/getPokemonSprite';
import { db } from '../database';
import config from '../../config.json';

interface PreviousPoll extends RowDataPacket {
    id: number;
    message_id: string;
}

export function pokepoll(readyClient: Client<true>): void {
    console.log(`Initializing pokepoll scheduler for ${readyClient.user.tag}`);

    const reminderChannelId = process.env.POKE_REMINDER_CHANNEL_ID;

    if (!reminderChannelId) {
        console.error('REMINDER_CHANNEL_ID is missing from .env');
        return;
    }

    cron.schedule(config.cron.pokepoll, async () => {
        try {
            const channel = await readyClient.channels.fetch(reminderChannelId);

            if (
                !channel ||
                !channel.isTextBased() ||
                !('send' in channel) ||
                !('messages' in channel)
            ) {
                console.error(
                    'Pokepoll reminder channel not found or cannot send messages.'
                );
                return;
            }

            // Retrieve the most recently created poll.
            const [previousPolls] = await db.execute<PreviousPoll[]>(
                `SELECT id, message_id
                 FROM pokemon_polls
                 ORDER BY created_at DESC, id DESC
                 LIMIT 1`
            );

            // Save the previous poll's results, if one exists.
            if (previousPolls.length > 0) {
                const previousPoll = previousPolls[0];

                let previousMessage;

                try {
                    previousMessage = await channel.messages.fetch(
                        previousPoll.message_id
                    );
                } catch (error: unknown) {
                    if (
                        error instanceof DiscordAPIError &&
                        error.code === 10008
                    ) {
                        console.warn(
                            `Previous poll ${previousPoll.message_id} no longer exists. Skipping result collection.`
                        );
                    } else {
                        throw error;
                    }
                }

                if (previousMessage) {
                    const poll = previousMessage.poll;

                    if (poll) {
                        // Only save results once Discord has finalized them.
                        if (!poll.resultsFinalized) {
                            console.warn(
                                `Poll ${previousPoll.message_id} results are not finalized yet.`
                            );
                        } else {
                            // Retrieve the vote counts for each answer.
                            const results = poll.answers.map(answer => ({
                                answer_id: answer.id,
                                answer_text: answer.text ?? '',
                                vote_count: answer.voteCount,
                            }));

                            // Do not save incomplete or unavailable vote counts.
                            if (results.some(result => result.vote_count == null)) {
                                console.warn(
                                    `Poll ${previousPoll.message_id} has unavailable vote counts.`
                                );
                            } else {
                                // Save the results in a transaction.
                                const connection = await db.getConnection();

                                try {
                                    await connection.beginTransaction();

                                    for (const result of results) {
                                        await connection.execute(
                                            `INSERT INTO pokemon_poll_results
                                                (poll_id, answer_id, answer_text, vote_count)
                                             VALUES (?, ?, ?, ?)
                                             ON DUPLICATE KEY UPDATE
                                                answer_text = VALUES(answer_text),
                                                vote_count = VALUES(vote_count)`,
                                            [
                                                previousPoll.id,
                                                result.answer_id,
                                                result.answer_text,
                                                result.vote_count,
                                            ]
                                        );
                                    }

                                    await connection.commit();
                                } catch (error) {
                                    await connection.rollback();
                                    throw error;
                                } finally {
                                    connection.release();
                                }
                            }
                        }
                    } else {
                        console.warn(
                            `Previous message ${previousPoll.message_id} is not a poll.`
                        );
                    }
                }
            }

            // Create the new poll.
            const pokemon1 = await getRandomPokemon(true);
            const pokemon2 = await getRandomPokemon(true);

            const pollMessage = await channel.send({
                poll: {
                    question: {
                        text: '❗❗Daily Pokepoll❗❗',
                    },
                    answers: [
                        { text: pokemon1.name, emoji: '1️⃣' },
                        { text: pokemon2.name, emoji: '2️⃣' },
                    ],
                    duration: 23,
                    allowMultiselect: false,
                },
            });

            // Save the new poll's Discord message ID.
            await db.execute(
                `INSERT INTO pokemon_polls (message_id)
                 VALUES (?)`,
                [pollMessage.id]
            );

            // Give each existing Poké Ball account its daily free ball.
            await db.execute(`
                CREATE TABLE IF NOT EXISTS pokeballs (
                    username VARCHAR(255) NOT NULL PRIMARY KEY,
                    pokeball_count INT NOT NULL DEFAULT 0
                )
            `);
            await db.execute(
                'UPDATE pokeballs SET pokeball_count = pokeball_count + ?',
                [config.pokemon.dailyPokeballGrant]
            );

            // Send the Pokémon images.
            const sprites = await Promise.all([
                getPokemonSprite(pokemon1.id),
                getPokemonSprite(pokemon2.id),
            ]);

            await channel.send({
                files: sprites,
            });

        } catch (error: unknown) {
            console.error('Daily pokepoll failed:', error);
        }
    }, {
        timezone: config.timezone,
    });

    console.log(`Pokepoll scheduler initialized: ${config.cron.pokepoll} (${config.timezone}).`);
}
