import { Message } from 'discord.js';

import { handleGeneralCommand } from './generalCommands';
import { handlePokemonCommand } from './pokemonCommands';

export async function commands(msg: Message): Promise<void> {
    if (msg.content.trim() === '!help') {
        await msg.reply([
            '!dog',
            '!news',
            '!weather',
            '!pokepoll',
            '!catch [1 or 2]',
            '!pokeball [amount]',
            '!pokeballcount',
            '!storage',
            '!lottery [#]',
            '!lotteryhelp',
            '!peanuts',
            '!help',
        ].join('\n'));
        return;
    }

    if (await handleGeneralCommand(msg)) return;
    await handlePokemonCommand(msg);
}
