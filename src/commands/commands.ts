import { Message } from 'discord.js';

import { handleGeneralCommand } from './generalCommands';
import { handlePokemonCommand } from './pokemonCommands';

export async function commands(msg: Message): Promise<void> {
    if (await handleGeneralCommand(msg)) return;
    await handlePokemonCommand(msg);
}
