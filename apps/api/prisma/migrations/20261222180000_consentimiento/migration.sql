-- T423 (SPEC-consentimiento-y-carga.md § Modelo de datos): lo que cada persona aceptó, con las
-- palabras de la casilla, la versión de la política y la fecha. Solo agrega una tabla: las cuentas
-- de antes quedan sin fila, que es justo lo que dice que todavía no aceptaron.
-- CreateTable
CREATE TABLE `consentimiento` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `origen` ENUM('REGISTRO', 'GOOGLE', 'CUENTA', 'RESERVA', 'TORNEO', 'CONTACTO') NOT NULL,
    `version_politica` VARCHAR(10) NOT NULL,
    `texto` VARCHAR(500) NOT NULL,
    `usuario_id` INTEGER NULL,
    `referencia_id` INTEGER NULL,
    `aceptado_en` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `consentimiento_usuario_id_version_politica_idx`(`usuario_id`, `version_politica`),
    INDEX `consentimiento_origen_referencia_id_idx`(`origen`, `referencia_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `consentimiento` ADD CONSTRAINT `consentimiento_usuario_id_fkey` FOREIGN KEY (`usuario_id`) REFERENCES `usuario`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

