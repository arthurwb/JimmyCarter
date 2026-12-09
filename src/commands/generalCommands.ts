import axios from 'axios';
import { Message, TextChannel } from 'discord.js';
import { RowDataPacket } from 'mysql2';

import { getWordCount } from '../util/profanityCounter';
import { getNews } from '../util/getNews';
import { getWeather } from '../util/getWeather';
import { db } from '../database';
import config from '../../config.json';

interface LotteryEntry extends RowDataPacket {
    number: string;
    date_created: string | Date;
}

interface UserPeanuts extends RowDataPacket {
    peanuts: number;
}

interface LotteryRequest extends RowDataPacket {
    last_request_at: string;
}

// These Discord usernames may make unlimited lottery requests.
const LOTTERY_REQUEST_INTERVAL_MS = config.lottery.requestIntervalMinutes * 60 * 1000;

const easternDateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: config.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});

async function ensurePeanutsTable(): Promise<void> {
    await db.execute(`
        CREATE TABLE IF NOT EXISTS user_peanuts (
            username VARCHAR(255) NOT NULL PRIMARY KEY,
            peanuts INT NOT NULL DEFAULT 0
        )
    `);
}

async function reserveLotteryRequest(username: string): Promise<number> {
    await db.execute(`
        CREATE TABLE IF NOT EXISTS lottery_requests (
            username VARCHAR(255) NOT NULL PRIMARY KEY,
            last_request_at VARCHAR(30) NOT NULL
        )
    `);

    await db.execute(
        `INSERT IGNORE INTO lottery_requests (username, last_request_at)
         VALUES (?, '1970-01-01T00:00:00.000Z')`,
        [username]
    );

    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [requests] = await connection.execute<LotteryRequest[]>(
            'SELECT last_request_at FROM lottery_requests WHERE username = ? FOR UPDATE',
            [username]
        );
        const now = new Date();
        const lastRequestAt = requests[0] ? new Date(requests[0].last_request_at) : null;
        const remaining = lastRequestAt && !Number.isNaN(lastRequestAt.getTime())
            ? LOTTERY_REQUEST_INTERVAL_MS - (now.getTime() - lastRequestAt.getTime())
            : 0;

        if (remaining > 0) {
            await connection.rollback();
            return remaining;
        }

        await connection.execute(
            'UPDATE lottery_requests SET last_request_at = ? WHERE username = ?',
            [now.toISOString(), username]
        );
        await connection.commit();
        return 0;
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

async function playLottery(msg: Message): Promise<void> {
    const guessPattern = new RegExp(
        `^!lottery\\s+(\\d{${config.lottery.minGuessDigits},${config.lottery.maxGuessDigits}})$`
    );
    const match = msg.content.trim().match(guessPattern);
    if (!match) {
        await msg.reply(`Use \`!lottery\` followed by ${config.lottery.minGuessDigits} to ${config.lottery.maxGuessDigits} digits.`);
        return;
    }
    const guess = match[1];

    await db.execute(`
        CREATE TABLE IF NOT EXISTS lottery (
            number VARCHAR(4) NOT NULL,
            date_created TEXT NOT NULL
        )
    `);

    const [entries] = await db.execute<LotteryEntry[]>(
        'SELECT `number`, date_created FROM lottery ORDER BY date_created DESC LIMIT 1'
    );
    let entry = entries[0];
    const now = new Date();
    const createdAt = entry
        ? entry.date_created instanceof Date
            ? entry.date_created
            : new Date(entry.date_created)
        : null;
    if (
        !entry ||
        !createdAt ||
        Number.isNaN(createdAt.getTime()) ||
        easternDateFormatter.format(createdAt) !== easternDateFormatter.format(now)
    ) {
        const number = String(
            Math.floor(Math.random() * (config.lottery.numberMax - config.lottery.numberMin + 1)) +
            config.lottery.numberMin
        ).padStart(4, '0');
        const dateCreated = now.toISOString();
        await db.execute(
            'INSERT INTO lottery (`number`, date_created) VALUES (?, ?)',
            [number, dateCreated]
        );
        entry = { number, date_created: dateCreated } as LotteryEntry;
    }

    const drawnNumber = String(entry.number).padStart(4, '0');
    const lotteryDate = easternDateFormatter.format(
        entry.date_created instanceof Date ? entry.date_created : new Date(entry.date_created)
    );
    await db.execute(`
        CREATE TABLE IF NOT EXISTS lottery_guesses (
            username VARCHAR(255) NOT NULL,
            lottery_date DATE NOT NULL,
            guess VARCHAR(4) NOT NULL,
            guessed_at VARCHAR(30) NOT NULL,
            PRIMARY KEY (username, lottery_date, guess)
        )
    `);

    const [priorGuesses] = await db.execute<RowDataPacket[]>(
        `SELECT guess FROM lottery_guesses
         WHERE username = ? AND lottery_date = ? AND guess = ?`,
        [msg.author.username, lotteryDate, guess]
    );
    if (priorGuesses.length > 0) {
        await msg.reply('You already guessed that exact number today.');
        return;
    }

    if (!config.lottery.whitelist.includes(msg.author.username)) {
        const remaining = await reserveLotteryRequest(msg.author.username);
        if (remaining > 0) {
            const minutes = Math.ceil(remaining / 60_000);
            const hours = Math.floor(minutes / 60);
            const remainingMinutes = minutes % 60;
            const wait = hours > 0 ? `${hours}h ${remainingMinutes}m` : `${minutes}m`;
            await msg.reply(`You can play the lottery again in ${wait}.`);
            return;
        }
    }

    let occurrenceCount = 0;
    if (guess.length === 1) {
        occurrenceCount = [...drawnNumber].filter(digit => digit === guess).length;
    } else {
        // Advance one position at a time so overlapping matches count too.
        for (let index = drawnNumber.indexOf(guess); index !== -1; index = drawnNumber.indexOf(guess, index + 1)) {
            occurrenceCount++;
        }
    }

    const success = occurrenceCount > 0;
    if (success) await ensurePeanutsTable();
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const [guessResult] = await connection.execute(
            `INSERT IGNORE INTO lottery_guesses (username, lottery_date, guess, guessed_at)
             VALUES (?, ?, ?, ?)`,
            [msg.author.username, lotteryDate, guess, new Date().toISOString()]
        );

        if ('affectedRows' in guessResult && guessResult.affectedRows === 0) {
            await connection.rollback();
            await msg.reply('You already guessed that exact number today.');
            return;
        }

        if (success) {
            const peanutsPerOccurrence = config.lottery.peanutsPerOccurrenceByGuessLength[
                String(guess.length) as keyof typeof config.lottery.peanutsPerOccurrenceByGuessLength
            ];
            const peanutsAwarded = peanutsPerOccurrence * occurrenceCount;
            await connection.execute(
                `INSERT INTO user_peanuts (username, peanuts)
                 VALUES (?, ?)
                 ON DUPLICATE KEY UPDATE peanuts = peanuts + VALUES(peanuts)`,
                [msg.author.username, peanutsAwarded]
            );
        }
        await connection.commit();
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
    await msg.reply(success ? 'Success!' : 'Failure!');
}

async function showPeanuts(msg: Message): Promise<void> {
    await ensurePeanutsTable();
    const [rows] = await db.execute<UserPeanuts[]>(
        'SELECT peanuts FROM user_peanuts WHERE username = ?',
        [msg.author.username]
    );
    await msg.reply(`You got ${rows[0]?.peanuts ?? 0} peanuts.`);
}

export async function handleGeneralCommand(msg: Message): Promise<boolean> {
    if (msg.content === '!dog') {
        try {
            const response = await axios.get('https://dog.ceo/api/breeds/image/random');
            const dogImageUrl = response.data.message;
            if (msg.channel instanceof TextChannel) {
                await msg.channel.send("Hey buddy, here's a cool dog picture I found on the internet.");
                await msg.channel.send({ files: [dogImageUrl] });
            }
        } catch (error) {
            console.error('Error fetching dog image:', error);
        }
        return true;
    }

    if (msg.content === '!fuck') {
        const wordCount = await getWordCount(msg);
        let response = 'You had said...\n';
        if (wordCount) {
            for (const word in wordCount) {
                if (Object.prototype.hasOwnProperty.call(wordCount, word)) {
                    response += `${word}: ${wordCount[word]} times\n`;
                }
            }
        }
        await msg.reply(response);
        return true;
    }

    if (msg.content === '!news') {
        if (msg.channel instanceof TextChannel) {
            await msg.channel.send(await getNews());
        }
        return true;
    }

    if (msg.content === '!weather') {
        if (msg.channel instanceof TextChannel) {
            const weather = await getWeather();
            let formattedWeather = '_ _';
            weather.temps.forEach((_, index) => {
                const times = weather.times[index].split(' ');
                formattedWeather += `\n${times[1]} ${times[2]}: ${weather.temps[index]}\u00B0F | ${weather.conditions[index]}`;
            });
            await msg.channel.send(formattedWeather);
        }
        return true;
    }

    if (msg.content === '!lotteryhelp') {
        await msg.reply(
            `Lottery rules: use \`!lottery\` followed by ${config.lottery.minGuessDigits} to ${config.lottery.maxGuessDigits} digits. A single digit wins for each time it appears; longer guesses must appear together in the same order. Each matching occurrence pays ${config.lottery.peanutsPerOccurrenceByGuessLength['1']} peanut${config.lottery.peanutsPerOccurrenceByGuessLength['1'] === 1 ? '' : 's'} for 1 digit, ${config.lottery.peanutsPerOccurrenceByGuessLength['2']} for 2 digits, ${config.lottery.peanutsPerOccurrenceByGuessLength['3']} for 3 digits, or ${config.lottery.peanutsPerOccurrenceByGuessLength['4']} for 4 digits.`
        );
        return true;
    }

    if (msg.content === '!peanuts') {
        await showPeanuts(msg);
        return true;
    }

    if (msg.content.startsWith('!lottery')) {
        await playLottery(msg);
        return true;
    }

    return false;
}
