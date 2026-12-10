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

interface StoredCatch extends RowDataPacket {
    pokemon_slug: string;
    catch_date: string | Date;
}

interface PeanutBalance extends RowDataPacket {
    peanuts: number;
}

async function ensurePokeballsTable(): Promise<void> {
    await db.execute(`
        CREATE TABLE IF NOT EXISTS pokeballs (
            username VARCHAR(255) NOT NULL PRIMARY KEY,
            pokeball_count INT NOT NULL DEFAULT 0
        )
    `);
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

    await ensurePokeballsTable();
    const connection = await db.getConnection();
    let outcome: { pokemonName: string; caught: boolean; catchChancePercent: string } | null = null;

    try {
        await connection.beginTransaction();
        // First-time users get one free ball and can use it in this catch request.
        await connection.execute(
            `INSERT IGNORE INTO pokeballs (username, pokeball_count)
             VALUES (?, 1)`,
            [msg.author.username]
        );
        const [ballRows] = await connection.execute<RowDataPacket[]>(
            'SELECT pokeball_count FROM pokeballs WHERE username = ? FOR UPDATE',
            [msg.author.username]
        );
        const pokeballCount = Number(ballRows[0]?.pokeball_count ?? 0);
        if (pokeballCount < 1) {
            await connection.rollback();
            await msg.reply(`You do not have any Poké Balls. Buy one with \`!pokeball\` for ${config.pokemon.pokeballCost} peanuts.`);
            return;
        }

        const [pokemonRows] = await connection.execute<CatchablePokemon[]>(
            `SELECT id, pokemon_id, pokemon_slug, pokemon_catchrate
             FROM catchable_pokemon
             ORDER BY id DESC
             LIMIT 2`
        );
        if (pokemonRows.length < 2) {
            await connection.rollback();
            await msg.reply('There are not two catchable Pokémon available yet.');
            return;
        }

        const pokemon = match[1] === '1' ? pokemonRows[1] : pokemonRows[0];
        const catchRate = Number(pokemon.pokemon_catchrate);
        if (!Number.isFinite(catchRate)) {
            throw new Error(`Invalid catch rate for ${pokemon.pokemon_slug}`);
        }

        const catchChance = (catchRate / config.pokemon.catchRateDivisor) * config.pokemon.catchRateMultiplier;
        const caught = Math.random() < catchChance;

        await connection.execute(
            'UPDATE pokeballs SET pokeball_count = pokeball_count - 1 WHERE username = ?',
            [msg.author.username]
        );
        if (caught) {
            await connection.execute(
                `INSERT INTO user_catches (username, pokemon_slug, catch_date)
                 VALUES (?, ?, ?)`,
                [msg.author.username, pokemon.pokemon_slug, new Date().toISOString()]
            );
        }
        await connection.commit();

        outcome = {
            pokemonName: pokemon.pokemon_slug,
            caught,
            catchChancePercent: `${(catchChance * 100).toFixed(1)}%`,
        };
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }

    if (outcome?.caught) {
        await msg.reply(`You caught **${outcome.pokemonName}**! Catch chance: ${outcome.catchChancePercent}.`);
    } else if (outcome) {
        await msg.reply(`**${outcome.pokemonName}** escaped! Catch chance: ${outcome.catchChancePercent}.`);
    }
}

async function buyPokeball(msg: Message): Promise<void> {
    await db.execute(`
        CREATE TABLE IF NOT EXISTS user_peanuts (
            username VARCHAR(255) NOT NULL PRIMARY KEY,
            peanuts INT NOT NULL DEFAULT 0
        )
    `);
    await ensurePokeballsTable();

    const match = msg.content.trim().match(/^!pokeball(?:\s+(\d+))?$/);
    const quantity = match ? Number(match[1] ?? 1) : NaN;
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
        await msg.reply('Use `!pokeball` or `!pokeball` followed by a positive whole number.');
        return;
    }
    const totalCost = quantity * config.pokemon.pokeballCost;
    if (!Number.isSafeInteger(totalCost)) {
        await msg.reply('That purchase quantity is too large.');
        return;
    }

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [balances] = await connection.execute<PeanutBalance[]>(
            'SELECT peanuts FROM user_peanuts WHERE username = ? FOR UPDATE',
            [msg.author.username]
        );
        if (!balances[0] || balances[0].peanuts < totalCost) {
            await connection.rollback();
            await msg.reply(`You need ${totalCost} peanuts to buy ${quantity} Poké Ball${quantity === 1 ? '' : 's'}.`);
            return;
        }

        await connection.execute(
            'UPDATE user_peanuts SET peanuts = peanuts - ? WHERE username = ?',
            [totalCost, msg.author.username]
        );
        await connection.execute(
            `INSERT INTO pokeballs (username, pokeball_count)
             VALUES (?, ?)
             ON DUPLICATE KEY UPDATE pokeball_count = pokeball_count + VALUES(pokeball_count)`,
            [msg.author.username, quantity]
        );
        await connection.commit();
        await msg.reply(`You bought ${quantity} Poké Ball${quantity === 1 ? '' : 's'} for ${totalCost} peanuts.`);
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

async function showPokeballCount(msg: Message): Promise<void> {
    await ensurePokeballsTable();
    const [rows] = await db.execute<RowDataPacket[]>(
        'SELECT pokeball_count FROM pokeballs WHERE username = ?',
        [msg.author.username]
    );
    const count = Number(rows[0]?.pokeball_count ?? 0);
    await msg.reply(`You have ${count} Poké Ball${count === 1 ? '' : 's'}. Each costs ${config.pokemon.pokeballCost} peanuts.`);
}

export async function handlePokemonCommand(msg: Message): Promise<void> {
    if (msg.content === '!pokepoll') {
        await createPokePoll(msg);
    } else if (msg.content === '!catchablepokepoll') {
        await sendCatchablePokemon(msg);
    } else if (msg.content.trim() === '!storage') {
        await showStorage(msg);
    } else if (msg.content.trim() === '!pokeballcount') {
        await showPokeballCount(msg);
    } else if (msg.content.trim() === '!pokeball' || msg.content.trim().startsWith('!pokeball ')) {
        await buyPokeball(msg);
    } else if (msg.content.startsWith('!catch')) {
        await catchPokemon(msg);
    }
}
