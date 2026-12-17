using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Pulse.WebApi.Data.Migrations
{
    /// <summary>
    /// persona-management 01 (#53): the persona template library and the persona archive, in one migration.
    /// <c>PersonaTemplates</c> gains the authoring columns (kind, type, verified, band, bio, voice notes, backstory,
    /// archive instant, timestamps, creator) and the per-organization unique handle index
    /// <c>IX_PersonaTemplates_OrganizationId_Handle</c>; <c>Personas</c> gains <c>VoiceNotes</c>, <c>Backstory</c> and
    /// <c>ArchivedAt</c> (all nullable, no backfill).
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>Backfill of existing template rows</b> (contract): the NOT NULL columns arrive with store defaults, so every
    /// existing row reads type <c>citizen</c>, kind <c>human</c>, band <c>nano</c>, unverified, voice notes
    /// <c>"(none yet)"</c>, and <c>CreatedAt</c> / <c>UpdatedAt</c> = the migration time (<c>SYSUTCDATETIME()</c>).
    /// </para>
    /// <para>
    /// <b>Pre-flight.</b> Narrowing <c>Handle</c> to <c>nvarchar(256)</c> and the unique index fail on over-long or
    /// duplicate (per organization, case-insensitive) handles. Nothing in production has written templates before this
    /// story, so neither should exist; if one does, the migration THROWS first, inside its own transaction, naming the rows,
    /// and changes nothing (the <c>PersonaHandleUniqueIndex</c> pattern).
    /// </para>
    /// </remarks>
    public partial class PersonaTemplatesAndArchive : Migration
    {
        /// <summary>The composite index key: organization first, then handle (CA1861 — not an inline array).</summary>
        private static readonly string[] IndexKeyColumns = ["OrganizationId", "Handle"];

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DECLARE @duplicates nvarchar(max);

                -- CI collation: this GROUP BY folds case exactly the way the unique index key will.
                SELECT @duplicates = STRING_AGG(
                        CONVERT(nvarchar(max), CONCAT(N'[', d.OrganizationId, N'] ', d.Handle, N' x', d.Occurrences)),
                        N'; ')
                FROM (
                    SELECT OrganizationId, MIN(Handle) AS Handle, COUNT(*) AS Occurrences
                    FROM [PersonaTemplates]
                    GROUP BY OrganizationId, Handle
                    HAVING COUNT(*) > 1
                ) AS d;

                IF @duplicates IS NOT NULL
                BEGIN
                    DECLARE @duplicateMessage nvarchar(2048) = CONCAT(
                        N'Cannot add IX_PersonaTemplates_OrganizationId_Handle: PersonaTemplates already contains duplicate ',
                        N'(OrganizationId, Handle) rows (case-insensitive). Rename or remove one of each group, then re-run. ',
                        N'Offending groups: ', @duplicates);
                    THROW 50000, @duplicateMessage, 1;
                END;

                IF EXISTS (SELECT 1 FROM [PersonaTemplates] WHERE DATALENGTH([Handle]) > 512)
                BEGIN
                    THROW 50000, N'Cannot narrow PersonaTemplates.Handle to nvarchar(256): at least one existing handle is longer than 256 characters. Shorten it before re-running this migration.', 1;
                END;
                """);

            migrationBuilder.AlterColumn<string>(
                name: "Handle",
                table: "PersonaTemplates",
                type: "nvarchar(256)",
                maxLength: 256,
                nullable: false,
                oldClrType: typeof(string),
                oldType: "nvarchar(max)");

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "ArchivedAt",
                table: "PersonaTemplates",
                type: "datetimeoffset",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "AudienceBand",
                table: "PersonaTemplates",
                type: "nvarchar(16)",
                maxLength: 16,
                nullable: false,
                defaultValue: "nano");

            migrationBuilder.AddColumn<string>(
                name: "Backstory",
                table: "PersonaTemplates",
                type: "nvarchar(4000)",
                maxLength: 4000,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Bio",
                table: "PersonaTemplates",
                type: "nvarchar(512)",
                maxLength: 512,
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "CreatedAt",
                table: "PersonaTemplates",
                type: "datetimeoffset",
                nullable: false,
                defaultValueSql: "SYSUTCDATETIME()");

            migrationBuilder.AddColumn<Guid>(
                name: "CreatedByStaffUserId",
                table: "PersonaTemplates",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Kind",
                table: "PersonaTemplates",
                type: "nvarchar(16)",
                maxLength: 16,
                nullable: false,
                defaultValue: "human");

            migrationBuilder.AddColumn<string>(
                name: "PersonaType",
                table: "PersonaTemplates",
                type: "nvarchar(32)",
                maxLength: 32,
                nullable: false,
                defaultValue: "citizen");

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "UpdatedAt",
                table: "PersonaTemplates",
                type: "datetimeoffset",
                nullable: false,
                defaultValueSql: "SYSUTCDATETIME()");

            migrationBuilder.AddColumn<bool>(
                name: "Verified",
                table: "PersonaTemplates",
                type: "bit",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<string>(
                name: "VoiceNotes",
                table: "PersonaTemplates",
                type: "nvarchar(4000)",
                maxLength: 4000,
                nullable: false,
                defaultValue: "(none yet)");

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "ArchivedAt",
                table: "Personas",
                type: "datetimeoffset",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Backstory",
                table: "Personas",
                type: "nvarchar(4000)",
                maxLength: 4000,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "VoiceNotes",
                table: "Personas",
                type: "nvarchar(4000)",
                maxLength: 4000,
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_PersonaTemplates_OrganizationId_Handle",
                table: "PersonaTemplates",
                columns: IndexKeyColumns,
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_PersonaTemplates_OrganizationId_Handle",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "ArchivedAt",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "AudienceBand",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "Backstory",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "Bio",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "CreatedAt",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "CreatedByStaffUserId",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "Kind",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "PersonaType",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "UpdatedAt",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "Verified",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "VoiceNotes",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "ArchivedAt",
                table: "Personas");

            migrationBuilder.DropColumn(
                name: "Backstory",
                table: "Personas");

            migrationBuilder.DropColumn(
                name: "VoiceNotes",
                table: "Personas");

            migrationBuilder.AlterColumn<string>(
                name: "Handle",
                table: "PersonaTemplates",
                type: "nvarchar(max)",
                nullable: false,
                oldClrType: typeof(string),
                oldType: "nvarchar(256)",
                oldMaxLength: 256);
        }
    }
}
