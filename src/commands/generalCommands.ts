import axios from 'axios';
import { Message, TextChannel } from 'discord.js';
import { RowDataPacket } from 'mysql2';

import { getWordCount } from '../util/profanityCounter';
import { getNews } from '../util/getNews';
import { getWeather } from '../util/getWeather';
import { db } from '../database';

interface LotteryEntry extends RowDataPacket {
    number: string;
    date_created: string | Date;
}

interface UserPeanuts extends RowDataPacket {
    peanuts: number;
}

// These Discord usernames may win the lottery more than once per day.
const lotteryWhitelist: string[] = ['brainhead'];

const easternDateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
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

async function playLottery(msg: Message): Promise<void> {
    const match = msg.content.trim().match(/^!lottery\s+(\d{1,4})$/);
    if (!match) {
        await msg.reply('Use `!lottery` followed by 1 to 4 digits.');
        return;
    }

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
        const number = String(Math.floor(Math.random() * 9999) + 1).padStart(4, '0');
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
    const isWhitelisted = lotteryWhitelist.includes(msg.author.username);
    await db.execute(`
        CREATE TABLE IF NOT EXISTS lottery_claims (
            username VARCHAR(255) NOT NULL,
            lottery_date DATE NOT NULL,
            PRIMARY KEY (username, lottery_date)
        )
    `);

    if (!isWhitelisted) {
        const [claims] = await db.execute<RowDataPacket[]>(
            'SELECT username FROM lottery_claims WHERE username = ? AND lottery_date = ?',
            [msg.author.username, lotteryDate]
        );
        if (claims.length > 0) {
            await msg.reply('You have already succeeded today. Try again when tomorrow’s lottery is active.');
            return;
        }
    }

    const guess = match[1];
    let occurrenceCount = 0;
    if (guess.length === 1) {
        occurrenceCount = [...drawnNumber].filter(digit => digit === guess).length;
    } else {
        // Advance one position at a time so overlapping matches count too.
        for (let index = drawnNumber.indexOf(guess); index !== -1; index = drawnNumber.indexOf(guess, index + 1)) {
            occurrenceCount++;
        }
    }

    if (occurrenceCount === 0) {
        await msg.reply('Failure!');
        return;
    }

    const peanutsPerOccurrence: Record<number, number> = {
        1: 1,
        2: 4,
        3: 16,
        4: 32,
    };
    const peanutsAwarded = peanutsPerOccurrence[guess.length] * occurrenceCount;

    await ensurePeanutsTable();
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        if (!isWhitelisted) {
            const [claimResult] = await connection.execute(
                `INSERT IGNORE INTO lottery_claims (username, lottery_date)
                 VALUES (?, ?)`,
                [msg.author.username, lotteryDate]
            );

            if ('affectedRows' in claimResult && claimResult.affectedRows === 0) {
                await connection.rollback();
                await msg.reply('You have already succeeded today. Try again when tomorrow’s lottery is active.');
                return;
            }
        }

        await connection.execute(
            `INSERT INTO user_peanuts (username, peanuts)
             VALUES (?, ?)
             ON DUPLICATE KEY UPDATE peanuts = peanuts + VALUES(peanuts)`,
            [msg.author.username, peanutsAwarded]
        );
        await connection.commit();
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
    await msg.reply('Success!');
}

async function showPeanuts(msg: Message): Promise<void> {
    await ensurePeanutsTable();
    const [rows] = await db.execute<UserPeanuts[]>(
        'SELECT peanuts FROM user_peanuts WHERE username = ?',
        [msg.author.username]
    );
    await msg.reply(`You have ${rows[0]?.peanuts ?? 0} peanuts.`);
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
            'Lottery rules: use `!lottery` followed by 1 to 4 digits. A single digit wins for each time it appears; 2 to 4 digits must appear together in the same order. Each matching occurrence pays 1 peanut for 1 digit, 4 for 2 digits, 16 for 3 digits, or 32 for 4 digits.'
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
