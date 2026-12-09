import { Message, TextChannel } from 'discord.js';
import { RowDataPacket } from 'mysql2';

import { db } from '../database';
import { getRandomPokemon } from '../util/getRandomPokemon';
import { getPokemonSprite } from '../util/getPokemonSprite';
import config from '../../config.json';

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

interface PeanutBalance extends RowDataPacket {
    peanuts: number;
}

// Add Discord usernames here to let them make more than one catch attempt per day.
const resetHour = config.pokemon.catchResetHour;

const easternDateFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: config.timezone,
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
    const catchDay = new Date(Date.UTC(year, month - 1, day - (hour < resetHour ? 1 : 0)));
    return catchDay.toISOString().slice(0, 10);
}

function easternLocalTimeToDate(year: number, month: number, day: number, hour: number): Date {
    const desiredUtc = Date.UTC(year, month - 1, day, hour);
    let timestamp = desiredUtc;

    // Iterative correction accounts for Eastern Standard and Daylight Time.
    for (let i = 0; i < 2; i++) {
        const local = easternDateParts(new Date(timestamp));
        const representedUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour);
        timestamp += desiredUtc - representedUtc;
    }
    return new Date(timestamp);
}

function timeUntilNextEasternReset(now: Date): string {
    const { year, month, day, hour } = easternDateParts(now);
    const target = new Date(Date.UTC(year, month - 1, day + (hour >= resetHour ? 1 : 0)));
    const reset = easternLocalTimeToDate(
        target.getUTCFullYear(),
        target.getUTCMonth() + 1,
        target.getUTCDate(),
        resetHour
    );
    const minutes = Math.ceil((reset.getTime() - now.getTime()) / 60_000);
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return hours > 0 ? `${hours}h ${remainingMinutes}m` : `${remainingMinutes}m`;
}

async function createPokePoll(msg: Message): Promise<void> {
    const pokemon1 = await getRandomPokemon();
    const pokemon2 = await getRandomPokemon();
    if (!(msg.channel instanceof TextChannel)) return;

    const sprites = await Promise.all([
        getPokemonSprite(pokemon1.id),
        getPokemonSprite(pokemon2.id),
    ]);
    await msg.channel.send({
        poll: {
            question: { text: 'Pick one...' },
            answers: [
                { text: pokemon1.name, emoji: '1️⃣' },
                { text: pokemon2.name, emoji: '2️⃣' },
            ],
            duration: 24,
            allowMultiselect: false,
        },
    });
    await msg.channel.send({ files: sprites });
}

async function sendCatchablePokemon(msg: Message): Promise<void> {
    const pokemon = await getRandomPokemon(true);
    if (!(msg.channel instanceof TextChannel)) return;

    const sprite = await getPokemonSprite(pokemon.id);
    await msg.channel.send({
        content: `Catchable Pokémon: **${pokemon.name}** (ID: ${pokemon.id}, catch rate: ${pokemon.capture_rate})`,
        files: [sprite],
    });
}

async function showStorage(msg: Message): Promise<void> {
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
            : date.toLocaleDateString('en-US', { timeZone: config.timezone });
        return `${index + 1}. **${pokemon_slug}** — ${caughtOn}`;
    });

    await msg.reply(`Your Pokémon storage:\n${catchList.join('\n')}`);
}

async function catchPokemon(msg: Message): Promise<void> {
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
    const now = new Date();
    const today = easternCatchDate(now);

    if (!config.pokemon.catchWhitelist.includes(username)) {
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

    const catchChance = (catchRate / config.pokemon.catchRateDivisor) * config.pokemon.catchRateMultiplier;
    const catchChancePercent = `${(catchChance * 100).toFixed(1)}%`;
    if (Math.random() < catchChance) {
        await db.execute(
            `INSERT INTO user_catches (username, pokemon_slug, catch_date)
             VALUES (?, ?, ?)`,
            [username, pokemon.pokemon_slug, new Date().toISOString()]
        );
        await msg.reply(`You caught **${pokemon.pokemon_slug}**! ${catchChancePercent}.`);
    } else {
        await msg.reply(`**${pokemon.pokemon_slug}** escaped! ${catchChancePercent}.`);
    }
}

async function buyPokeball(msg: Message): Promise<void> {
    await db.execute(`
        CREATE TABLE IF NOT EXISTS user_peanuts (
            username VARCHAR(255) NOT NULL PRIMARY KEY,
            peanuts INT NOT NULL DEFAULT 0
        )
    `);
    await db.execute(`
        CREATE TABLE IF NOT EXISTS user_catch_attempts (
            username VARCHAR(255) NOT NULL,
            attempt_date DATE NOT NULL,
            UNIQUE KEY one_attempt_per_day (username, attempt_date)
        )
    `);

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [balances] = await connection.execute<PeanutBalance[]>(
            'SELECT peanuts FROM user_peanuts WHERE username = ? FOR UPDATE',
            [msg.author.username]
        );
        if (!balances[0] || balances[0].peanuts < config.pokemon.pokeballCost) {
            await connection.rollback();
            await msg.reply(`You need ${config.pokemon.pokeballCost} peanuts to buy this here pokemon ball.`);
            return;
        }

        await connection.execute(
            'UPDATE user_peanuts SET peanuts = peanuts - ? WHERE username = ?',
            [config.pokemon.pokeballCost, msg.author.username]
        );
        await connection.execute(
            'DELETE FROM user_catch_attempts WHERE username = ?',
            [msg.author.username]
        );
        await connection.commit();
        await msg.reply('*Give you a pokeball*.');
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

export async function handlePokemonCommand(msg: Message): Promise<void> {
    if (msg.content === '!pokepoll') {
        await createPokePoll(msg);
    } else if (msg.content === '!catchablepokepoll') {
        await sendCatchablePokemon(msg);
    } else if (msg.content.trim() === '!storage') {
        await showStorage(msg);
    } else if (msg.content.trim() === '!pokeball') {
        await buyPokeball(msg);
    } else if (msg.content.startsWith('!catch')) {
        await catchPokemon(msg);
    }
}
