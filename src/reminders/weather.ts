
import { Client, TextChannel } from 'discord.js';
import cron from 'node-cron';

import { getWeather } from '../util/getWeather';
import weatherJSON from '../../responses/weather.json';
import config from '../../config.json';

// Types
type TemperatureCategory =
    | 'danger_cold'
    | 'very_cold'
    | 'cold'
    | 'normal'
    | 'hot'
    | 'very_hot'
    | 'danger_hot'
    | 'misc';

type PrecipitationCategory =
    | 'Thunderstorm'
    | 'Snow'
    | 'Rain'
    | 'Drizzle'
    | 'Clouds'
    | 'misc';

// Configuration
const PRECIPITATION_PRIORITY: Record<string, number> = config.weather.precipitationPriority;

// Helpers

function randomResponse<T>(responses: T[]): T {
    return responses[Math.floor(Math.random() * responses.length)];
}

function getTemperatureResponse(temp: number): string {
    const category = (
        config.weather.temperatureThresholds.find(
            threshold => temp <= (threshold.max ?? Infinity)
        )?.category as TemperatureCategory | undefined
    ) ?? 'misc';

    return randomResponse(weatherJSON.temp[category]);
}

function getPrecipitationResponse(
    conditions: string[]
): string {
    const precipitation = conditions
        .filter(condition => condition in PRECIPITATION_PRIORITY)
        .sort(
            (a, b) =>
                PRECIPITATION_PRIORITY[b] - PRECIPITATION_PRIORITY[a]
        )[0] as PrecipitationCategory | undefined;

	if (!precipitation) {
		return `OBJECT: ${conditions}`
	}
    return randomResponse(
        weatherJSON.precip[precipitation ?? 'misc']
    );
}

function formatWeatherMessage(weatherData: {
    day: number;
    night: number;
    conditions: string[];
}): string {
    const dayResponse = getTemperatureResponse(weatherData.day);
    const nightResponse = getTemperatureResponse(weatherData.night);
    const precipitationResponse = getPrecipitationResponse(
        weatherData.conditions
    );
	return `**WEATHER:** Looks like its gonna be ${dayResponse} today and then ${nightResponse} tonight. Also, it looks like its going to ${precipitationResponse} today.`
}

// Discord

async function sendWeatherUpdate(client: Client<true>): Promise<void> {
    const channelId = process.env.REMINDER_CHANNEL_ID;

    if (!channelId) {
        console.error('REMINDER_CHANNEL_ID is missing from .env');
        return;
    }

    try {
        const channel = await client.channels.fetch(channelId);

        if (!channel?.isTextBased() || !('send' in channel)) {
            console.error('Reminder channel not found or cannot send messages.');
            return;
        }

        const weatherData = await getWeather();
        const message = formatWeatherMessage(weatherData);

        await channel.send(message);
		console.log(message);

        console.log('Daily weather event completed.');
    } catch (error: unknown) {
        console.error('Daily weather event failed:', error);
    }
}

// Scheduler

export function weather(client: Client<true>): void {
    console.log(`Initializing weather scheduler for ${client.user.tag}`);

    cron.schedule(
        config.cron.weather,
        async () => await sendWeatherUpdate(client),
        { timezone: config.timezone }
    );

    console.log(`Weather scheduler initialized: ${config.cron.weather} (${config.timezone}).`);
}
