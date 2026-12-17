using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Pulse.WebApi.Data.Migrations
{
    /// <summary>
    /// persona-management 05 (#57): template avatars. Creates <c>OrganizationMediaAssets</c> (organization-scoped images,
    /// unique <c>BlobName</c>, indexed <c>OrganizationId</c>) and adds two nullable columns to <c>PersonaTemplates</c>:
    /// <c>AvatarLibraryId</c> (<c>nvarchar(128)</c>, a bundled-library id) and <c>AvatarOrganizationMediaId</c> (a foreign
    /// key to <c>OrganizationMediaAssets</c>, Restrict), with <c>CK_PersonaTemplates_OneAvatarSource</c> (at most one is
    /// set). Additive only: no existing row changes (both columns read NULL), no backfill. Deploy and rollback notes:
    /// <c>docs/OPERATE.md</c>.
    /// </summary>
    public partial class PersonaTemplateAvatars : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "AvatarLibraryId",
                table: "PersonaTemplates",
                type: "nvarchar(128)",
                maxLength: 128,
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "AvatarOrganizationMediaId",
                table: "PersonaTemplates",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "OrganizationMediaAssets",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    OrganizationId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Kind = table.Column<string>(type: "nvarchar(16)", maxLength: 16, nullable: false),
                    ContentType = table.Column<string>(type: "nvarchar(64)", maxLength: 64, nullable: false),
                    BlobName = table.Column<string>(type: "nvarchar(256)", maxLength: 256, nullable: false),
                    Bytes = table.Column<long>(type: "bigint", nullable: false),
                    OriginalFileName = table.Column<string>(type: "nvarchar(255)", maxLength: 255, nullable: false),
                    UploadedByStaffUserId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_OrganizationMediaAssets", x => x.Id);
                });

            migrationBuilder.CreateIndex(
                name: "IX_PersonaTemplates_AvatarOrganizationMediaId",
                table: "PersonaTemplates",
                column: "AvatarOrganizationMediaId");

            migrationBuilder.AddCheckConstraint(
                name: "CK_PersonaTemplates_OneAvatarSource",
                table: "PersonaTemplates",
                sql: "[AvatarLibraryId] IS NULL OR [AvatarOrganizationMediaId] IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_OrganizationMediaAssets_BlobName",
                table: "OrganizationMediaAssets",
                column: "BlobName",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_OrganizationMediaAssets_OrganizationId",
                table: "OrganizationMediaAssets",
                column: "OrganizationId");

            migrationBuilder.AddForeignKey(
                name: "FK_PersonaTemplates_OrganizationMediaAssets_AvatarOrganizationMediaId",
                table: "PersonaTemplates",
                column: "AvatarOrganizationMediaId",
                principalTable: "OrganizationMediaAssets",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_PersonaTemplates_OrganizationMediaAssets_AvatarOrganizationMediaId",
                table: "PersonaTemplates");

            migrationBuilder.DropTable(
                name: "OrganizationMediaAssets");

            migrationBuilder.DropIndex(
                name: "IX_PersonaTemplates_AvatarOrganizationMediaId",
                table: "PersonaTemplates");

            migrationBuilder.DropCheckConstraint(
                name: "CK_PersonaTemplates_OneAvatarSource",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "AvatarLibraryId",
                table: "PersonaTemplates");

            migrationBuilder.DropColumn(
                name: "AvatarOrganizationMediaId",
                table: "PersonaTemplates");
        }
    }
}
