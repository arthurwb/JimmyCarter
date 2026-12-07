import axios from 'axios';
import { Message, TextChannel } from 'discord.js';
import { RowDataPacket } from 'mysql2';

import { getWordCount } from '../util/profanityCounter';
import { getNews } from '../util/getNews';
import { getWeather } from '../util/getWeather';
import { getRandomPokemon } from '../util/getRandomPokemon';
import { getPokemonSprite } from '../util/getPokemonSprite';
import { db } from '../database';

interface CatchablePokemon extends RowDataPacket {
    id: number;
    pokemon_id: string;
    pokemon_slug: string;
    pokemon_catchrate: string;
}

interface CatchAttempt extends RowDataPacket {
    attempt_date: string;
}

interface StoredCatch extends RowDataPacket {
    pokemon_slug: string;
    catch_date: string | Date;
}

// Add Discord usernames here to let them make more than one catch attempt per day.
const catchWhitelist: string[] = ["brainhead"];

const easternDateFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
});

function easternDateParts(date: Date): { year: number; month: number; day: number; hour: number } {
    const parts = Object.fromEntries(
        easternDateFormatter.formatToParts(date).map(({ type, value }) => [type, value])
    );
    return {
        year: Number(parts.year),
        month: Number(parts.month),
        day: Number(parts.day),
        hour: Number(parts.hour),
    };
}

function easternCatchDate(date: Date): string {
    const { year, month, day, hour } = easternDateParts(date);
    const catchDay = new Date(Date.UTC(year, month - 1, day - (hour < 19 ? 1 : 0)));
    return catchDay.toISOString().slice(0, 10);
}

function easternLocalTimeToDate(year: number, month: number, day: number, hour: number): Date {
    const desiredUtc = Date.UTC(year, month - 1, day, hour);
    let timestamp = desiredUtc;

    // Correct the initial guess using the formatted Eastern local time; this also
    // accounts for daylight saving time changes.
    for (let i = 0; i < 2; i++) {
        const local = easternDateParts(new Date(timestamp));
        const representedUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour);
        timestamp += desiredUtc - representedUtc;
    }
    return new Date(timestamp);
}

function timeUntilNextEasternReset(now: Date): string {
    const { year, month, day, hour } = easternDateParts(now);
    const target = new Date(Date.UTC(year, month - 1, day + (hour >= 19 ? 1 : 0)));
    const reset = easternLocalTimeToDate(
        target.getUTCFullYear(),
        target.getUTCMonth() + 1,
        target.getUTCDate(),
        19
    );
    const minutes = Math.ceil((reset.getTime() - now.getTime()) / 60_000);
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return hours > 0 ? `${hours}h ${remainingMinutes}m` : `${remainingMinutes}m`;
}

export const commands = async (msg: Message): Promise<void> =>  {
    if (msg.content === '!dog') {
        axios.get('https://dog.ceo/api/breeds/image/random')
            .then(response => {
                const dogImageUrl = response.data.message;
                if (msg.channel instanceof TextChannel) {
                    msg.channel.send("Hey buddy, here's a cool dog picture I found on the internet.");
                    msg.channel.send({ files: [dogImageUrl] });
                }
            })
            .catch(error => {
                console.error('Error fetching dog image:', error);
            });
    } else if (msg.content === '!fuck') {
        const wordCount = await getWordCount(msg)
        let res = "You had said...\n"
        if (wordCount) {
            for (let word in wordCount) {
                if (wordCount.hasOwnProperty(word)) {
                    res = res + `${word}: ${wordCount[word]} times\n`
                }
            }
        }
        msg.reply(res);
    } else if (msg.content === "!news") {
        if (msg.channel instanceof TextChannel) {
            msg.channel.send(await getNews());
        }
    } else if (msg.content === "!weather") {
        if (msg.channel instanceof TextChannel) {
            const weather = await getWeather();
            let formattedWeather = "_ _";
            weather.temps.forEach((_, index) => {
                const times = weather.times[index].split(" ");
                formattedWeather = formattedWeather + `\n${times[1]} ${times[2]}: ${weather.temps[index]}\u00B0F | ${weather.conditions[index]}`
            })
            msg.channel.send(formattedWeather);
        }
    } else if (msg.content === "!pokepoll") {
        const pokemon1 = await getRandomPokemon();
        const pokemon2 = await getRandomPokemon();
        if (msg.channel instanceof TextChannel) {
            const sprites = await Promise.all([
                getPokemonSprite(pokemon1.id),
                getPokemonSprite(pokemon2.id),
            ]);
            await msg.channel.send({
                poll: {
                question: {
                    text: "Pick one...",
                },
                answers: [
                    {text: pokemon1.name, emoji: "1️⃣"},
                    {text: pokemon2.name, emoji: "2️⃣"}
                ],
                duration: 24,
                allowMultiselect: false,
                },
            });
            msg.channel.send({
                files: sprites,
            })
        }
    } else if (msg.content === "!catchablepokepoll") {
        const pokemon = await getRandomPokemon(true);
        if (msg.channel instanceof TextChannel) {
            const sprite = await getPokemonSprite(pokemon.id);
            await msg.channel.send({
                content: `Catchable Pokémon: **${pokemon.name}** (ID: ${pokemon.id}, catch rate: ${pokemon.capture_rate})`,
                files: [sprite],
            });
        }
    } else if (msg.content.trim() === '!storage') {
        const [catches] = await db.execute<StoredCatch[]>(
            `SELECT pokemon_slug, catch_date
             FROM user_catches
             WHERE username = ?
             ORDER BY catch_date DESC`,
            [msg.author.username]
        );

        if (catches.length === 0) {
            await msg.reply('You have not caught any Pokémon yet.');
            return;
        }

        const catchList = catches.map(({ pokemon_slug, catch_date }, index) => {
            const date = catch_date instanceof Date ? catch_date : new Date(catch_date);
            const caughtOn = Number.isNaN(date.getTime())
                ? String(catch_date).split('T')[0]
                : date.toLocaleDateString('en-US', { timeZone: 'America/New_York' });
            return `${index + 1}. **${pokemon_slug}** — ${caughtOn}`;
        });

        await msg.reply(`Your Pokémon storage:\n${catchList.join('\n')}`);
    } else if (msg.content.startsWith('!catch')) {
        const match = msg.content.trim().match(/^!catch\s+([12])$/);
        if (!match) {
            await msg.reply('Use `!catch 1` or `!catch 2`.');
            return;
        }

        // Keep failed attempts too, so the daily limit survives bot restarts.
        await db.execute(`
            CREATE TABLE IF NOT EXISTS user_catch_attempts (
                username VARCHAR(255) NOT NULL,
                attempt_date DATE NOT NULL,
                UNIQUE KEY one_attempt_per_day (username, attempt_date)
            )
        `);

        const [pokemonRows] = await db.execute<CatchablePokemon[]>(
            `SELECT id, pokemon_id, pokemon_slug, pokemon_catchrate
             FROM catchable_pokemon
             ORDER BY id DESC
             LIMIT 2`
        );
        if (pokemonRows.length < 2) {
            await msg.reply('There are not two catchable Pokémon available yet.');
            return;
        }

        const username = msg.author.username;
        const whitelisted = catchWhitelist.includes(username);
        const now = new Date();
        const today = easternCatchDate(now);

        if (!whitelisted) {
            const [attemptRows] = await db.execute<CatchAttempt[]>(
                `SELECT attempt_date
                 FROM user_catch_attempts
                 WHERE username = ? AND attempt_date = ?`,
                [username, today]
            );
            if (attemptRows.length > 0) {
                await msg.reply(
                    `You have already tried to catch a Pokémon today. Try again in ${timeUntilNextEasternReset(now)}.`
                );
                return;
            }

            const [insertResult] = await db.execute(
                `INSERT IGNORE INTO user_catch_attempts (username, attempt_date)
                 VALUES (?, ?)`,
                [username, today]
            );
            if ('affectedRows' in insertResult && insertResult.affectedRows === 0) {
                await msg.reply(
                    `You have already tried to catch a Pokémon today. Try again in ${timeUntilNextEasternReset(now)}.`
                );
                return;
            }
        }

        const pokemon = match[1] === '1' ? pokemonRows[1] : pokemonRows[0];
        const catchRate = Number(pokemon.pokemon_catchrate);
        if (!Number.isFinite(catchRate)) {
            throw new Error(`Invalid catch rate for ${pokemon.pokemon_slug}`);
        }

        const catchChance = (catchRate / 255) * 2;
        const catchChancePercent = `${(catchChance * 100).toFixed(1)}%`;
        const caught = Math.random() < catchChance;
        if (caught) {
            await db.execute(
                `INSERT INTO user_catches (username, pokemon_slug, catch_date)
                 VALUES (?, ?, ?)`,
                [username, pokemon.pokemon_slug, new Date().toISOString()]
            );
            await msg.reply(
                `You caught **${pokemon.pokemon_slug}**! ${catchChancePercent}.`
            );
        } else {
            await msg.reply(
                `**${pokemon.pokemon_slug}** escaped! ${catchChancePercent}.`
            );
        }
    }
}
