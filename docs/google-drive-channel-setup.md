# Google Drive Channel Setup

This channel now supports browser OAuth, per-channel workspace folders, file search, and file content loading into workbook formulas.

## Google Cloud checklist

1. Open Google Cloud Console.
2. Create or choose a project for MetaCells integrations.
3. Enable the Google Drive API.
4. Configure the OAuth consent screen.
5. Create an OAuth client of type `Web application`.
6. Add the redirect URI:

   `{your-public-backend-url}/channels/googledrive/oauth/callback`

   Example:

   `https://app.example.com/channels/googledrive/oauth/callback`

7. Save the generated `Client ID` and `Client secret`.

## Recommended scopes

- `https://www.googleapis.com/auth/drive.readonly`
- `https://www.googleapis.com/auth/drive.file`

`drive.readonly` is used for search and download.

`drive.file` is used for creating the workspace folder and uploads created by MetaCells.

## MetaCells behavior

- Each Google Drive channel can connect a different Google account.
- On first connect or upload, MetaCells creates a workspace folder named `metacells-<channel-id>` unless `folderId` is already set.
- The resolved folder id is saved back into the channel settings.

## Workbook formulas

- `=DRIVE_SEARCH("invoice")`
- `=DRIVE_SEARCH("invoice", 25)`
- `=DRIVE_SEARCH("invoice", "drive", 25)`
- `=DRIVE_FILE(A2, "drive")`
- `=DRIVE_FILE_TEXT(A2, "drive")`

`DRIVE_SEARCH` spills `id`, `name`, `mimeType`, and `url`.

`DRIVE_FILE` materializes the remote file as a workbook attachment.

That means a later formula can use `@B2` if `B2` contains `=DRIVE_FILE(...)`, and the attachment content will be resolved into text.
