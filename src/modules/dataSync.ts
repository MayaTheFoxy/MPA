// Never send Private MPA data across the server and never accept Private MPA data
import { HookFunction } from "@/util/sdk";
import { Module, ModuleIsPublic, ModuleTitle } from "@/modules/_module";
import { FindCharacterInRoom, GetMPAMessageFromChat, HookedMessage, hookedMessages, MPAMessageContent, SendMPAMessage } from "@/util/messaging";
import { settings as registeredSettings } from "@/util/registerModules";

// Only accept categories and records that are part of MPA's own settings

/**
 * Check that a category received from another player is a known, public module
 */
function IsSyncableCategory(category: unknown): category is ModuleTitle
{
    return (Object.values(ModuleTitle) as unknown[]).includes(category)
      && ModuleIsPublic(category as ModuleTitle);
}

/**
 * Check that a record received from another player is a registered setting of the category
 * @param category - Must already be validated with IsSyncableCategory
 */
function IsSyncableRecord(category: ModuleTitle, record: unknown): record is string
{
    // Only read when a message is received, after RegisterModules has filled in the settings
    return typeof record === "string" && Object.hasOwn(registeredSettings[category] ?? {}, record);
}

/**
 * Copy only the known, public parts of the settings received from another player
 */
function SanitizeSettings(settings: object): MPARecords
{
    const sanitized = {} as MPARecords;
    for (const [category, value] of Object.entries(settings))
    {
        if (IsSyncableCategory(category))
        {
            sanitized[category] = value;
        }
    }

    // Not modules, but are part of the synced data
    const { version, lastOnline } = settings as Partial<MPARecords>;
    if (typeof version === "string")
    {
        sanitized.version = version;
    }
    if (typeof lastOnline === "number")
    {
        sanitized.lastOnline = lastOnline;
    }
    return sanitized;
}

/**
 * Sync all of your current settings with everyone else
 * @param reply - If we want others to share their settings back
 * @param target - Share only to this one MemberNumber
 */
export function SettingSync(reply: boolean = false, target?: number): void
{
    const settings = structuredClone(Player.MPA);
    Object.keys(settings).forEach((moduleTitle) =>
    {
        if (!ModuleIsPublic(moduleTitle as ModuleTitle))
        {
            delete settings[moduleTitle];
        }
    });
    SendMPAMessage({
        message: "SettingSync",
        settings: settings,
        reply: reply
    }, target);
}

/**
 * Sync all of your current settings of a given category with others
 * @param category - Which ModuleTitle category to share
 * @param target - Share only to this one MemberNumber
 */
export function CategorySync(category: ModuleTitle, target?: number): void
{
    if (!ModuleIsPublic(category))
    {
        return;
    }
    SendMPAMessage({
        message: "CategorySync",
        category: category,
        value: Player.MPA[category]
    }, target);
}

/**
 * Sync only a single record from a given category with others
 * @param category - Which ModuleTitle category to share
 * @param record - Record within ModuleTitle you want to share
 * @param target - Share only to this one MemberNumber
 */
export function RecordSync(category: ModuleTitle, record: string, target?: number): void
{
    RecordsSync([{ category: category, record: record }], target);
}

type TransmitRecords = { category: ModuleTitle; record: string; value?: any }[];
/**
 * Sync multiple records from any given category with others
 * @param records.category - Which ModuleTitle category to share
 * @param records.record - Record within ModuleTitle you want to share
 * @param target - Share only to this one MemberNumber
 */
export function RecordsSync(records: TransmitRecords, target?: number): void
{
    for (let i = records.length - 1; i >= 0; i--)
    {
        const record = records[i];
        if (!ModuleIsPublic(record.category))
        {
            records.splice(i, 1);
            continue;
        }
        record.value = Player.MPA[record.category][record.record];
    }
    if (records.length === 0)
    {
        return;
    }
    SendMPAMessage({
        message: "RecordsSync",
        records: records
    }, target);
}

export class DataSyncModule extends Module
{
    get Title(): ModuleTitle
    {
        return ModuleTitle.DataSync;
    }

    get SyncListeners(): HookedMessage[]
    {
        return [
            {
                module: ModuleTitle.DataSync,
                message: "SettingSync",
                action: function (sender: Character, content: MPAMessageContent): void
                {
                    if (sender.MemberNumber === Player.MemberNumber)
                    {
                        return;
                    }
                    if (!content.settings || typeof content.settings !== "object")
                    {
                        return;
                    }
                    sender.MPA = SanitizeSettings(content.settings);
                    if (content.reply)
                    {
                        SettingSync(false, sender.MemberNumber);
                    }
                }
            }, {
                module: ModuleTitle.DataSync,
                message: "CategorySync",
                action: function (sender: Character, content: MPAMessageContent): void
                {
                    if (sender.MemberNumber === Player.MemberNumber)
                    {
                        return;
                    }
                    if (!IsSyncableCategory(content.category))
                    {
                        return;
                    }
                    if (!sender.MPA)
                    {
                        SettingSync(false, sender.MemberNumber);
                    }
                    else
                    {
                        sender.MPA[content.category] = content.value;
                    }
                }
            }, {
                module: ModuleTitle.DataSync,
                message: "RecordsSync",
                action: function (sender: Character, content: MPAMessageContent): void
                {
                    if (sender.MemberNumber === Player.MemberNumber)
                    {
                        return;
                    }
                    if (!Array.isArray(content.records))
                    {
                        return;
                    }
                    for (const record of content.records as TransmitRecords)
                    {
                        if (!IsSyncableCategory(record?.category) || !IsSyncableRecord(record.category, record.record))
                        {
                            continue;
                        }
                        if (!sender?.MPA?.[record.category])
                        {
                            CategorySync(record.category, sender.MemberNumber);
                        }
                        else
                        {
                            sender.MPA[record.category][record.record] = record.value;
                        }
                    }
                }
            }
        ];
    }

    Load(): void
    {
        super.Load();

        // MPA loaded in a chatroom, Sync with others in the room
        if (ChatRoomCharacter.length !== 0)
        {
            SettingSync(true);
        }

        // When joining a room, sync MPA settings with everyone else
        HookFunction(ModuleTitle.DataSync, "ChatRoomSync", 0, (args, next) =>
        {
            const ret = next(args);
            SettingSync(true);
            return ret;
        });

        // Sync request, handle and reply if needed
        HookFunction(ModuleTitle.DataSync, "ChatRoomMessage", 0, (args, next) =>
        {
            const data = args[0];
            const content = GetMPAMessageFromChat(data);
            if (!content)
            {
                return next(args);
            }
            const sender = FindCharacterInRoom(data.Sender ?? "", { MemberNumber: true, Name: false, Nickname: false });
            if (!sender)
            {
                return next(args);
            }

            // Handle the data listeners
            hookedMessages.forEach((hook) =>
            {
                if (content.message === hook.message)
                {
                    hook.action(sender, content);
                }
            });
        });
    }

    Unload(): void
    {
        super.Unload();
    }
}
