# Corporate Empire: design notes (US and Canada version)

## The map

The game covers the lower 48 states and southern Canada, with 81 city territories: 65 US and 16 Canadian. Every hex belongs to the nearest city in its own country. Cities crowd together in the east, so territories there are small. Out west one city serves an enormous area. Denver's hinterland is about 114,000 square miles and New York's about 19,000.

The projection is equal-area, so a hex in Florida covers the same ground as a hex in Alberta. The Great Lakes are water. There are 30 ports, and ten of them are on the Great Lakes and St. Lawrence Seaway. Map data is from Natural Earth, which is in the public domain.

## The main idea

Owning something and controlling it are different things. Each territory has three separate prizes: its assets, its City Hall and its public. City Hall takes 22% of what other companies earn there, so an owner without political friends and a politician without assets both have a reason to deal.

## Regional advantage

- **Popularity spreads.** Where a company leads the public with more than 30%, some of each neighboring public comes around every quarter without a campaign. Stronger leads carry further, big cities sway smaller ones, and owning the local newspaper or television station adds 30%.
- **Neighbors make you stronger.** Each neighboring territory where you hold City Hall or lead the public makes campaigns 6% stronger, assets 3% richer and takeovers 3 points likelier, for up to four neighbors.
- **Ports share lanes.** Each other port you or a partner own on the same water adds 6% to a port's income, for up to four. The lanes are the Great Lakes and Seaway, the Atlantic, the Gulf and the Pacific.

Influence still fades by about 5% a quarter, so a region has to be defended.

## What stops the richest player buying everything

Players get four orders a quarter however rich they are (SkyReach gets five). Head-office costs rise faster than the number of assets. Shareholders take 15% of idle cash above $250M.

## Balance, as tested

In the last 36 automated games with six companies, win rates ran from 4% to 35%. An even split would be 17%. Gander Bros. and TeleView were strongest at 35%. Bushel & Peck and SkyReach were weakest at 4%. Seven games ended early: three infrastructure, three political and one balanced.

A simple automated player that follows the advisers won 8 of 10 games on easy, 3 of 10 on standard and 3 of 10 on hard. These are small samples, and win rates moved by 10 to 20 points between runs of similar rules.

## Architecture

The rules are plain JavaScript with no connection to the screen. The whole game is one block of plain data, and every change goes through two functions, `applyOrder` and `endTurn`. The computer rivals use the same functions as the player. Random numbers come from a seed stored in the game. A server could run the same file to check multiplayer turns.

## Not in this version

Joint ventures, shared ownership, exclusive regions, creating your own company, sound, accounts and multiplayer.
