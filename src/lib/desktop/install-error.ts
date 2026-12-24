export function errorMessage(value: unknown) {
    if (typeof value === 'string') {
        return value;
    }

    if (value instanceof Error) {
        return value.message;
    }

    return '';
}

export function isAgentSkillsFolderMissingError(value: unknown) {
    const message = errorMessage(value).toLowerCase();
    return message.includes('skills directory was not found') && message.includes('choose its location first');
}

export function isArchiveDownloadNetworkError(value: unknown) {
    const message = errorMessage(value).toLowerCase();
    return message.includes('archive request failed') || message.includes('could not read archive response');
}
