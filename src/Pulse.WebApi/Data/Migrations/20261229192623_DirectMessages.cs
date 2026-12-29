using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Pulse.WebApi.Data.Migrations
{
    /// <summary>
    /// direct-messages 01 (#114): the one migration of the direct-messages feature. Creates <c>DmConversations</c> (one row per
    /// persona pair per exercise: unique <c>(ExerciseId, PersonaLowId, PersonaHighId)</c>; alternate key <c>(ExerciseId, Id)</c>),
    /// <c>DmMessages</c> (soft-deleted; unique <c>(ConversationId, Sequence)</c>, which includes <c>ExerciseId</c>,
    /// <c>SenderPersonaId</c> and <c>DeletedAt</c> so the polled conversation list stays inside it, and unique
    /// <c>(ConversationId, SenderPersonaId, ClientMessageId)</c>) and <c>DmReadStates</c> (unique <c>(ConversationId, PersonaId)</c>). Both child tables reference
    /// their conversation by a same-exercise composite foreign key (Restrict). All three are exercise-scoped, behind the
    /// central filter. Additive only: three new tables, no existing row or column changes, no backfill. Rollback
    /// (<c>Down</c>) drops the three tables and their rows.
    /// </summary>
    public partial class DirectMessages : Migration
    {
        private static readonly string[] ConversationPrincipalColumns = ["ExerciseId", "Id"];
        private static readonly string[] HighSideIndexColumns = ["ExerciseId", "PersonaHighId"];
        private static readonly string[] PairIndexColumns = ["ExerciseId", "PersonaLowId", "PersonaHighId"];
        private static readonly string[] IdempotencyIndexColumns = ["ConversationId", "SenderPersonaId", "ClientMessageId"];
        private static readonly string[] SequenceIndexColumns = ["ConversationId", "Sequence"];
        private static readonly string[] SequenceIndexIncludedColumns = ["ExerciseId", "SenderPersonaId", "DeletedAt"];
        private static readonly string[] ConversationForeignKeyColumns = ["ExerciseId", "ConversationId"];
        private static readonly string[] ReadStateIndexColumns = ["ConversationId", "PersonaId"];

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "DmConversations",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ExerciseId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    PersonaLowId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    PersonaHighId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    LastSequence = table.Column<long>(type: "bigint", nullable: false),
                    CreatedScenarioTime = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    LastMessageWallClock = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_DmConversations", x => x.Id);
                    table.UniqueConstraint("AK_DmConversations_ExerciseId_Id", x => new { x.ExerciseId, x.Id });
                });

            migrationBuilder.CreateTable(
                name: "DmMessages",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ExerciseId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ConversationId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    SenderPersonaId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    Sequence = table.Column<long>(type: "bigint", nullable: false),
                    Body = table.Column<string>(type: "nvarchar(2000)", maxLength: 2000, nullable: false),
                    ClientMessageId = table.Column<string>(type: "nvarchar(64)", maxLength: 64, nullable: false),
                    Origin = table.Column<string>(type: "nvarchar(32)", maxLength: 32, nullable: false),
                    ActingHumanId = table.Column<string>(type: "nvarchar(256)", maxLength: 256, nullable: false),
                    CreatedScenarioTime = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    CreatedWallClock = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                    DeletedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_DmMessages", x => x.Id);
                    table.ForeignKey(
                        name: "FK_DmMessages_DmConversations_ExerciseId_ConversationId",
                        columns: x => new { x.ExerciseId, x.ConversationId },
                        principalTable: "DmConversations",
                        principalColumns: ConversationPrincipalColumns,
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "DmReadStates",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ExerciseId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    ConversationId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    PersonaId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                    LastReadSequence = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_DmReadStates", x => x.Id);
                    table.ForeignKey(
                        name: "FK_DmReadStates_DmConversations_ExerciseId_ConversationId",
                        columns: x => new { x.ExerciseId, x.ConversationId },
                        principalTable: "DmConversations",
                        principalColumns: ConversationPrincipalColumns,
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_DmConversations_ExerciseId_PersonaHighId",
                table: "DmConversations",
                columns: HighSideIndexColumns);

            migrationBuilder.CreateIndex(
                name: "IX_DmConversations_ExerciseId_PersonaLowId_PersonaHighId",
                table: "DmConversations",
                columns: PairIndexColumns,
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_DmMessages_ConversationId_SenderPersonaId_ClientMessageId",
                table: "DmMessages",
                columns: IdempotencyIndexColumns,
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_DmMessages_ConversationId_Sequence",
                table: "DmMessages",
                columns: SequenceIndexColumns,
                unique: true)
                .Annotation("SqlServer:Include", SequenceIndexIncludedColumns);

            migrationBuilder.CreateIndex(
                name: "IX_DmMessages_ExerciseId_ConversationId",
                table: "DmMessages",
                columns: ConversationForeignKeyColumns);

            migrationBuilder.CreateIndex(
                name: "IX_DmReadStates_ConversationId_PersonaId",
                table: "DmReadStates",
                columns: ReadStateIndexColumns,
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_DmReadStates_ExerciseId_ConversationId",
                table: "DmReadStates",
                columns: ConversationForeignKeyColumns);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "DmMessages");

            migrationBuilder.DropTable(
                name: "DmReadStates");

            migrationBuilder.DropTable(
                name: "DmConversations");
        }
    }
}
